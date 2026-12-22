/* 侧载源 · 静态前台
 * 数据源：data/apps.json（唯一维护入口），由 scripts/build-source.mjs 派生出 source.json 与 manifests
 */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const state = { data: null, q: '', cat: 'all', sort: 'recent', page: 1, per: 24 };

  /* 每页条数：宽屏 24，窄屏 12，让手机上一屏一页 */
  const perPage = () => (window.matchMedia('(max-width:760px)').matches ? 12 : 24);

  /* ---------------- 工具 ---------------- */
  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (!n) return '—';
    const u = ['B', 'KB', 'MB', 'GB'];
    let i = 0, v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + u[i];
  }
  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d)) return '—';
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function ago(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const s = (Date.now() - d.getTime()) / 1000;
    if (s < 60) return '刚刚';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
    if (s < 86400 * 30) return Math.floor(s / 86400) + ' 天前';
    return fmtDate(iso);
  }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('on'), 1900);
  }

  async function copy(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast('已复制到剪贴板');
      return true;
    } catch (_) {
      toast('复制失败，请手动选择文本');
      return false;
    }
  }

  /* ---------------- 数据视图 ---------------- */
  const siteBase = (() => {
    const u = new URL(location.href);
    u.hash = '';
    u.search = '';
    if (!u.pathname.endsWith('/')) u.pathname = u.pathname.replace(/[^/]*$/, '');
    return u;
  })();
  const abs = (rel) => new URL(rel, siteBase).href;
  const sourceUrl = () => abs('source.json');

  function apps() {
    const list = (state.data && state.data.apps) || [];
    return list.map((a) => {
      const versions = (a.versions || []).slice().sort((x, y) => new Date(y.date || 0) - new Date(x.date || 0));
      return Object.assign({}, a, { versions, cur: versions[0] || {} });
    });
  }

  function catName(id) {
    const c = ((state.data && state.data.categories) || []).find((x) => x.id === id);
    return c ? c.name : (id || '未分类');
  }

  function filtered() {
    const q = state.q.trim().toLowerCase();
    let list = apps();
    if (state.cat !== 'all') list = list.filter((a) => a.category === state.cat);
    if (q) {
      list = list.filter((a) =>
        [a.name, a.bundleIdentifier, a.developerName, catName(a.category), a.localizedDescription]
          .some((v) => String(v || '').toLowerCase().includes(q))
      );
    }
    const by = {
      recent: (a, b) => new Date(b.cur.date || 0) - new Date(a.cur.date || 0),
      name: (a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'),
      size: (a, b) => (a.cur.size || 0) - (b.cur.size || 0),
    }[state.sort];
    return list.sort(by);
  }

  /* ---------------- 渲染 ---------------- */
  function renderStatic() {
    const src = state.data.source || {};
    document.title = src.name || '侧载源';
    $('#brandName').textContent = src.name || '侧载源';
    $('#footName').textContent = src.name || '侧载源';
    $('#srcTitle').textContent = src.name || '侧载源';
    $('#srcDesc').textContent = src.description || '一个静态托管的 iOS 侧载源。';
    $('#srcUrl').value = sourceUrl();
    $('#srcUrl2').value = sourceUrl();

    const repo = src.repository || '';
    const gh = repo ? `https://github.com/${repo}` : '#';
    $('#navSubmit').href = repo ? `${gh}/issues/new?template=submit-app.yml` : '#';
    $('#submitBtn2').onclick = () => { if (repo) location.href = `${gh}/issues/new?template=submit-app.yml`; };
    $('#emptySubmit').onclick = () => { if (repo) location.href = `${gh}/issues/new?template=submit-app.yml`; };
    $('#footRepo').href = gh;
    $('#footIssues').href = repo ? `${gh}/issues?q=is%3Aissue+label%3Apublished` : '#';
    $('#footSubmit').href = repo ? `${gh}/issues/new?template=submit-app.yml` : '#';

    const ss = (u) => (u ? `sidestore://source?url=${encodeURIComponent(u)}` : '#');
    const as = (u) => (u ? `altstore://source?url=${encodeURIComponent(u)}` : '#');
    $('#openSideStore').href = ss(sourceUrl());
    $('#openAltStore').href = as(sourceUrl());

    const list = apps();
    const totalVer = list.reduce((n, a) => n + a.versions.length, 0);
    const totalSize = list.reduce((n, a) => n + (Number(a.cur.size) || 0), 0);
    $('#stats').innerHTML = [
      ['stat__n', list.length, '个应用'],
      ['stat__n', totalVer, '个版本'],
      ['stat__n', fmtSize(totalSize), '收录体积'],
    ].map(([cls, v, k]) => `<div><div class="${cls}">${esc(v)}</div><div class="stat__k">${esc(k)}</div></div>`).join('');
  }

  function renderChips() {
    const list = apps();
    const cats = ((state.data && state.data.categories) || []).map((c) => ({
      id: c.id, name: c.name, n: list.filter((a) => a.category === c.id).length,
    })).filter((c) => c.n > 0);
    const total = list.length;
    const html = [`<button class="chip ${state.cat === 'all' ? 'on' : ''}" data-cat="all">全部 <span class="chip__n">${total}</span></button>`]
      .concat(cats.map((c) => `<button class="chip ${state.cat === c.id ? 'on' : ''}" data-cat="${esc(c.id)}">${esc(c.name)} <span class="chip__n">${c.n}</span></button>`))
      .join('');
    $('#chips').innerHTML = html;
    $$('#chips .chip').forEach((b) => b.addEventListener('click', () => {
      state.cat = b.dataset.cat;
      state.page = 1;
      renderChips();
      renderGrid(true);
    }));
  }

  function card(a) {
    const icon = a.icon ? abs(a.icon) : abs('favicon.png');
    return `<button class="card" data-app="${esc(a.bundleIdentifier)}">
      <img class="card__icon" src="${esc(icon)}" alt="" loading="lazy" onerror="this.dataset.n=(+this.dataset.n||0)+1;if(this.dataset.n<3){this.src='${esc(icon)}'+(this.src.indexOf('?')<0?'?':'&')+'r='+Date.now()}else{this.onerror=null;this.src='${abs('favicon.png')}'}">
      <div class="card__main">
        <div class="card__name">${esc(a.name)}</div>
        <div class="card__dev">${esc(a.developerName || '未知开发者')}</div>
        <div class="card__desc">${esc(a.localizedDescription || '暂无简介')}</div>
        <div class="card__foot">
          <span class="pill pill--accent">v${esc(a.cur.version || '—')}</span>
          <span class="pill">${esc(catName(a.category))}</span>
          <span class="dot-sep"></span>
          <span>${esc(fmtSize(a.cur.size))}</span>
          <span class="dot-sep"></span>
          <span>${esc(ago(a.cur.date))}</span>
        </div>
      </div>
    </button>`;
  }

  function renderGrid(keepScroll) {
    const list = filtered();
    const all = apps();
    const grid = $('#grid'), empty = $('#empty'), pager = $('#pager');
    if (!list.length) {
      grid.innerHTML = '';
      pager.hidden = true;
      pager.innerHTML = '';
      empty.hidden = false;
      if (!all.length) {
        $('#emptyTitle').textContent = '这个源里还没有应用';
        $('#emptyDesc').textContent = '提交 Issue 表单后，维护者打上 approved 标签，Actions 会自动解析安装包并发布到这里。';
        $('#emptySubmit').hidden = false;
      } else {
        $('#emptyTitle').textContent = '没有匹配的应用';
        $('#emptyDesc').textContent = '换个关键词或切回「全部」分类试试。';
        $('#emptySubmit').hidden = true;
      }
      return;
    }
    empty.hidden = true;

    state.per = perPage();
    const pages = Math.max(1, Math.ceil(list.length / state.per));
    if (state.page > pages) state.page = pages;
    if (state.page < 1) state.page = 1;
    const start = (state.page - 1) * state.per;
    const slice = list.slice(start, start + state.per);

    grid.innerHTML = slice.map(card).join('');
    $$('#grid .card').forEach((b) => b.addEventListener('click', () => openDetail(b.dataset.app)));
    renderPager(pages, list.length, start, slice.length);
    if (keepScroll) $('#catalog').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* 页码序列：1 … 4 5 6 … 12 */
  function pageNumbers(cur, pages) {
    if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
    const out = [1];
    const from = Math.max(2, cur - 1), to = Math.min(pages - 1, cur + 1);
    if (from > 2) out.push('…');
    for (let i = from; i <= to; i++) out.push(i);
    if (to < pages - 1) out.push('…');
    out.push(pages);
    return out;
  }

  function renderPager(pages, total, start, shown) {
    const pager = $('#pager');
    if (pages <= 1) {
      pager.hidden = true;
      pager.innerHTML = '';
      return;
    }
    pager.hidden = false;
    const nums = pageNumbers(state.page, pages).map((n) => (n === '…'
      ? '<span class="pager__gap">…</span>'
      : `<button class="pager__btn ${n === state.page ? 'on' : ''}" data-page="${n}" aria-label="第 ${n} 页"${n === state.page ? ' aria-current="page"' : ''}>${n}</button>`)).join('');
    pager.innerHTML = `
      <div class="pager__info">第 ${start + 1}–${start + shown} 个，共 ${total} 个</div>
      <div class="pager__row">
        <button class="pager__btn pager__btn--wide" data-page="${state.page - 1}" ${state.page === 1 ? 'disabled' : ''} aria-label="上一页">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 6-6 6 6 6"/></svg>上一页
        </button>
        <div class="pager__nums">${nums}</div>
        <button class="pager__btn pager__btn--wide" data-page="${state.page + 1}" ${state.page === pages ? 'disabled' : ''} aria-label="下一页">
          下一页<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9.5 6 6 6-6 6"/></svg>
        </button>
      </div>`;
    $$('#pager [data-page]').forEach((b) => b.addEventListener('click', () => {
      if (b.disabled) return;
      const n = Number(b.dataset.page);
      if (!n || n === state.page) return;
      state.page = n;
      renderGrid(true);
    }));
  }

  /* ---------------- 详情 ---------------- */
  function manifestUrl(a, v) {
    const safe = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');
    return abs(`manifests/${safe(a.bundleIdentifier)}-${safe(v.version)}.plist`);
  }

  function openDetail(bundleId) {
    const a = apps().find((x) => x.bundleIdentifier === bundleId);
    if (!a) return;
    const icon = a.icon ? abs(a.icon) : abs('favicon.png');

    $('#dIcon').src = icon;
    $('#dIcon').onerror = () => { $('#dIcon').src = abs('favicon.png'); };
    $('#dName').textContent = a.name;
    $('#dDev').textContent = a.developerName || '未知开发者';
    $('#dBadges').innerHTML = [
      `<span class="pill pill--accent">v${esc(a.cur.version || '—')}</span>`,
      `<span class="pill">${esc(catName(a.category))}</span>`,
      `<span class="pill">${esc(fmtSize(a.cur.size))}</span>`,
      `<span class="pill">最低 iOS ${esc(a.cur.minOSVersion || '—')}</span>`,
    ].join('');

    $('#dDesc').textContent = a.localizedDescription || '暂无简介';
    $('#dMeta').innerHTML = [
      ['Bundle ID', a.bundleIdentifier],
      ['版本', `${a.cur.version || '—'}${a.cur.build ? `（构建 ${a.cur.build}）` : ''}`],
      ['最低系统', `iOS ${a.cur.minOSVersion || '—'}`],
      ['安装包体积', fmtSize(a.cur.size)],
      ['更新时间', fmtDate(a.cur.date)],
      ['版本数', `${a.versions.length} 个`],
    ].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');

    $('#dNotes').textContent = a.cur.notes || '这个版本没有填写更新说明。';
    $('#dAutoTag').hidden = !a.cur.notesAuto;

    $('#dInstall').onclick = () => {
      const m = manifestUrl(a, a.cur);
      location.href = `itms-services://?action=download-manifest&url=${encodeURIComponent(m)}`;
      toast('正在交给系统安装…如无响应请用 SideStore 安装');
    };
    $('#dCopySrc').onclick = () => copy(sourceUrl());
    const repo = (state.data.source || {}).repository;
    const issue = a.cur.issue || a.sourceIssue;
    const link = $('#dIssue');
    if (repo && issue) { link.href = `https://github.com/${repo}/issues/${issue}`; link.hidden = false; }
    else link.hidden = true;

    $('#dVerCount').textContent = a.versions.length > 1 ? `共 ${a.versions.length} 个` : '';
    $('#dVersions').innerHTML = a.versions.map((v, i) => `
      <div class="ver">
        <span class="ver__v">v${esc(v.version || '—')}${i === 0 ? '<span class="tag tag--new">最新</span>' : ''}</span>
        <span class="ver__meta">${esc(fmtDate(v.date))} · ${esc(fmtSize(v.size))} · iOS ${esc(v.minOSVersion || '—')}</span>
        <span class="ver__acts">
          <button class="btn btn--ghost" data-dl="${esc(v.downloadURL)}">下载</button>
          ${v.size ? `<button class="btn btn--ghost" data-cp="${esc(v.downloadURL)}">复制</button>` : ''}
        </span>
      </div>`).join('');
    $$('#dVersions [data-cp]').forEach((b) => b.addEventListener('click', () => copy(b.dataset.cp)));
    $$('#dVersions [data-dl]').forEach((b) => b.addEventListener('click', () => window.open(b.dataset.dl, '_blank', 'noopener')));

    $('#sheet').hidden = false;
    document.body.style.overflow = 'hidden';
    history.replaceState(null, '', '#/app/' + encodeURIComponent(bundleId));
  }

  function closeDetail() {
    $('#sheet').hidden = true;
    document.body.style.overflow = '';
    history.replaceState(null, '', location.pathname + location.search);
  }

  /* ---------------- 主题 ---------------- */
  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('sl-theme', t); } catch (_) {}
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = t === 'dark' ? '#000000' : '#ffffff';
  }
  function initTheme() {
    let t = 'light';
    try { t = localStorage.getItem('sl-theme') || ''; } catch (_) {}
    if (!t) t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    applyTheme(t);
    $('#themeToggle').addEventListener('click', () => {
      applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });
  }

  /* ---------------- 事件 ---------------- */
  function bind() {
    $('#copySrc').addEventListener('click', () => copy(sourceUrl()));
    $('#copySrc2').addEventListener('click', () => copy(sourceUrl()));
    $$('[data-copy-src]').forEach((b) => b.addEventListener('click', () => copy(sourceUrl())));
    const openAdd = () => { $('#addModal').hidden = false; };
    $('#addSourceBtn').addEventListener('click', openAdd);
    $('#addSourceBtn2').addEventListener('click', openAdd);

    $$('[data-close]').forEach((el) => el.addEventListener('click', () => {
      $('#addModal').hidden = true;
      if (!$('#sheet').hidden) closeDetail();
    }));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('#addModal').hidden) $('#addModal').hidden = true;
      else if (!$('#sheet').hidden) closeDetail();
    });

    let t = 0;
    $('#q').addEventListener('input', (e) => {
      clearTimeout(t);
      t = setTimeout(() => { state.q = e.target.value; state.page = 1; renderGrid(); }, 120);
    });
    $('#sort').addEventListener('change', (e) => { state.sort = e.target.value; state.page = 1; renderGrid(true); });
    $$('[data-cat-jump]').forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      state.cat = 'all'; state.q = ''; state.page = 1; $('#q').value = '';
      renderChips(); renderGrid();
      $('#catalog').scrollIntoView({ behavior: 'smooth' });
    }));

    /* 窗口宽度跨过断点时每页条数会变，重排一次 */
    let rt = 0, lastPer = perPage();
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        if (perPage() === lastPer) return;
        lastPer = perPage();
        state.page = 1;
        renderGrid();
      }, 200);
    });
  }

  /* ---------------- 启动 ---------------- */
  async function boot() {
    initTheme();
    bind();
    try {
      const res = await fetch('data/apps.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      state.data = await res.json();
    } catch (err) {
      $('#srcDesc').textContent = '数据加载失败：' + err.message + '（请确认 data/apps.json 存在且格式正确）';
      $('#grid').innerHTML = '';
      $('#empty').hidden = false;
      $('#emptyTitle').textContent = '数据加载失败';
      $('#emptyDesc').textContent = String(err.message);
      $('#emptySubmit').hidden = true;
      return;
    }
    renderStatic();
    renderChips();
    renderGrid();

    const m = location.hash.match(/^#\/app\/(.+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (apps().some((a) => a.bundleIdentifier === id)) openDetail(id);
    }
  }

  boot();
})();