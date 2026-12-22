/* 侧载源 · 静态前台
 * 数据源：data/apps.json（唯一维护入口），由 scripts/build-source.mjs 派生出 source.json 与 manifests
 * 2026-12-22 设计优化：首屏骨架、每页条数、新上架筛选、TrollStore-only 标识、更新说明区分官方/自动
 */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const NEW_DAYS = 14;
  const state = { data: null, q: '', cat: 'all', sort: 'recent', page: 1, per: 24, onlyNew: false };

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

  function toast(msg, kind) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.toggle('toast--ok', kind !== 'err');
    el.classList.toggle('toast--err', kind === 'err');
    el.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('on'), 1900);
  }

  async function copy(text, btn) {
    let ok = false;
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
      ok = true;
    } catch (_) { ok = false; }
    if (ok) {
      toast('已复制到剪贴板', 'ok');
      // Button feedback: green "已复制" state, then restore original label.
      if (btn && btn.classList && !btn.classList.contains('btn--copied')) {
        const orig = btn.textContent;
        const hadSvg = btn.querySelector('svg');
        btn.classList.add('btn--copied');
        if (!hadSvg && orig.trim()) btn.textContent = '已复制 ✓';
        clearTimeout(btn._ct);
        btn._ct = setTimeout(() => {
          btn.classList.remove('btn--copied');
          if (!hadSvg && orig.trim()) btn.textContent = orig;
        }, 1600);
      }
    } else {
      toast('复制失败，请手动选择文本', 'err');
    }
    return ok;
  }

  /* Ripple on buttons (transform/opacity only). Cards are buttons too,
   * so they are excluded - their hover lift is feedback enough. */
  function bindRipple() {
    document.addEventListener('pointerdown', (e) => {
      const b = e.target.closest('.btn');
      if (!b || b.closest('.card')) return;
      const r = b.getBoundingClientRect();
      const s = document.createElement('span');
      s.className = 'ripple';
      const d = Math.max(r.width, r.height) * 2.1;
      s.style.width = s.style.height = d + 'px';
      s.style.left = (e.clientX - r.left - d / 2) + 'px';
      s.style.top = (e.clientY - r.top - d / 2) + 'px';
      b.appendChild(s);
      setTimeout(() => s.remove(), 600);
    });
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

  /* 新上架：只有一个版本、且当前版本在最近 NEW_DAYS 天内。
   * 不能只看日期：批量导入时很多老应用的版本日期也被写成导入当天，
   * 单版本 + 近期才是“刚上架到本站”的可靠信号（2026-12-22 实测：29 个）。 */
  function isNew(a) {
    if (!a.versions || a.versions.length !== 1) return false;
    const t = new Date(a.cur.date || 0).getTime();
    if (!t) return false;
    return Date.now() - t < NEW_DAYS * 86400 * 1000;
  }

  /* TrollStore-only：下载链接是 .tipa。
   * 注意：发布流程会把包重存为 .ipa，所以 apps.json/source.json 里
   * 通常看不到 .tipa，只能在上游直链阶段判断；这里做通用检测，
   * 若数据里没有 .tipa 链接则不显示该标识，不做硬编码名单。 */
  function isTrollOnly(a) {
    return (a.versions || []).some((v) => String(v.downloadURL || '').toLowerCase().endsWith('.tipa'));
  }

  function newCount() { return apps().filter(isNew).length; }

  function filtered() {
    const q = state.q.trim().toLowerCase();
    let list = apps();
    if (state.cat !== 'all') list = list.filter((a) => a.category === state.cat);
    if (state.onlyNew) list = list.filter(isNew);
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
    const latest = list.reduce((m, a) => {
      const d = new Date(a.cur.date || 0).getTime();
      return d > m ? d : m;
    }, 0);
    const stats = [
      [list.length, '个应用'],
      [newCount(), `个新上架（${NEW_DAYS} 天内）`],
      [totalVer, '个版本'],
      [fmtSize(totalSize), '收录体积'],
    ];
    $('#stats').innerHTML = stats.map(([v, k]) => `<div><div class="stat__n">${esc(v)}</div><div class="stat__k">${esc(k)}</div></div>`).join('');
    if (latest) $('#footUpdated').textContent = ` · 最后更新 ${fmtDate(new Date(latest).toISOString())}`;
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

  function card(a, i) {
    const icon = a.icon ? abs(a.icon) : abs('favicon.png');
    const badges = [];
    if (isNew(a)) badges.push('<span class="card__badge">新上架</span>');
    /* 卡名旁只放「新上架」；TrollStore 标识统一放在底部 pill，避免重复 */
    return `<button class="card" data-app="${esc(a.bundleIdentifier)}" style="--i:${Number(i) || 0}">
      <img class="card__icon" src="${esc(icon)}" alt="" width="58" height="58" loading="lazy" decoding="async" onerror="this.dataset.n=(+this.dataset.n||0)+1;if(this.dataset.n<3){this.src='${esc(icon)}'+(this.src.indexOf('?')<0?'?':'&')+'r='+Date.now()}else{this.onerror=null;this.src='${abs('favicon.png')}'}">
      <div class="card__main">
        <div class="card__name">${esc(a.name)}${badges.join('')}</div>
        <div class="card__dev">${esc(a.developerName || '未知开发者')}</div>
        <div class="card__desc">${esc(a.localizedDescription || '暂无简介')}</div>
        <div class="card__foot">
          <span class="pill pill--accent">v${esc(a.cur.version || '—')}</span>
          <span class="pill">${esc(catName(a.category))}</span>
          ${isTrollOnly(a) ? '<span class="pill pill--troll">仅 TrollStore</span>' : ''}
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
    const rc = $('#resultCount');
    if (!list.length) {
      grid.innerHTML = '';
      pager.hidden = true;
      pager.innerHTML = '';
      if (rc) rc.textContent = all.length ? `共 ${all.length} 个应用，没有匹配的结果` : '';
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

    const pages = Math.max(1, Math.ceil(list.length / state.per));
    if (state.page > pages) state.page = pages;
    if (state.page < 1) state.page = 1;
    const start = (state.page - 1) * state.per;
    const slice = list.slice(start, start + state.per);

    grid.innerHTML = slice.map((a, i) => card(a, i)).join('');
    $$('#grid .card').forEach((b) => b.addEventListener('click', () => openDetail(b.dataset.app)));
    if (rc) {
      rc.textContent = `共 ${list.length} 个应用 · 显示第 ${start + 1}–${start + slice.length} 个${state.onlyNew ? ' · 仅新上架' : ''}`;
      rc.classList.remove('is-flash');
      void rc.offsetWidth;
      rc.classList.add('is-flash');
    }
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
      isNew(a) ? '<span class="pill pill--new">新上架</span>' : '',
      isTrollOnly(a) ? '<span class="pill pill--troll">仅 TrollStore</span>' : '',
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
    $('#dRealTag').hidden = !!a.cur.notesAuto;
    if (isTrollOnly(a)) {
      $('#dNotes').textContent = '仅支持 TrollStore 安装：用 AltStore / SideStore 普通签名装上后无法使用。\n\n' + $('#dNotes').textContent;
    }

    $('#dInstall').onclick = () => {
      const m = manifestUrl(a, a.cur);
      location.href = `itms-services://?action=download-manifest&url=${encodeURIComponent(m)}`;
      toast('正在交给系统安装…如无响应请用 SideStore 安装');
    };
    $('#dCopySrc').onclick = (e) => copy(sourceUrl(), e.currentTarget);
    const repo = (state.data.source || {}).repository;
    const issue = a.cur.issue || a.sourceIssue;
    const link = $('#dIssue');
    if (repo && issue) { link.href = `https://github.com/${repo}/issues/${issue}`; link.hidden = false; }
    else link.hidden = true;

    $('#dVerCount').textContent = a.versions.length > 1 ? `共 ${a.versions.length} 个` : '';
    $('#dVersions').innerHTML = a.versions.map((v, i) => `
      <div class="ver">
        <span class="ver__v">v${esc(v.version || '—')}${i === 0 ? '<span class="tag tag--new">最新</span>' : ''}</span>
        <span class="ver__meta">${esc(fmtDate(v.date))} · ${esc(fmtSize(v.size))} · iOS ${esc(v.minOSVersion || '—')}${v.notes ? ` · ${esc(v.notes)}` : ''}</span>
        <span class="ver__acts">
          <button class="btn btn--ghost" data-dl="${esc(v.downloadURL)}">下载</button>
          ${v.size ? `<button class="btn btn--ghost" data-cp="${esc(v.downloadURL)}">复制</button>` : ''}
        </span>
      </div>`).join('');
    $$('#dVersions [data-cp]').forEach((b) => b.addEventListener('click', () => copy(b.dataset.cp, b)));
    $$('#dVersions [data-dl]').forEach((b) => b.addEventListener('click', () => window.open(b.dataset.dl, '_blank', 'noopener')));

    cancelClose($('#sheet'));
    $('#sheet').hidden = false;
    document.body.style.overflow = 'hidden';
    history.replaceState(null, '', '#/app/' + encodeURIComponent(bundleId));
  }

  /* 关闭动画期间若被重新打开，必须取消挂起的隐藏，否则新打开的面板会被吞掉。 */
  const closeTimers = new WeakMap();

  function cancelClose(el) {
    const t = closeTimers.get(el);
    if (t) { clearTimeout(t); closeTimers.delete(el); }
    el.classList.remove('is-closing');
  }

  function animatedClose(el, ms, done) {
    if (el.hidden || el.classList.contains('is-closing')) return;
    cancelClose(el);
    el.classList.add('is-closing');
    closeTimers.set(el, setTimeout(() => {
      closeTimers.delete(el);
      if (!el.classList.contains('is-closing')) return;
      el.hidden = true;
      el.classList.remove('is-closing');
      if (done) done();
    }, ms));
  }

  function closeDetail() {
    const sheet = $('#sheet');
    animatedClose(sheet, 180, () => { document.body.style.overflow = ''; });
    if (!sheet.hidden) history.replaceState(null, '', location.pathname + location.search);
  }

  /* Animated close for the add-source modal. */
  function closeModal() {
    animatedClose($('#addModal'), 170);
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
    $('#themeToggle').addEventListener('click', (e) => {
      const btn = e.currentTarget;
      applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
      btn.classList.add('is-spinning');
      setTimeout(() => btn.classList.remove('is-spinning'), 480);
    });
  }

  /* ---------------- 事件 ---------------- */
  function bind() {
    $('#copySrc').addEventListener('click', (e) => copy(sourceUrl(), e.currentTarget));
    $('#copySrc2').addEventListener('click', (e) => copy(sourceUrl(), e.currentTarget));
    $$('[data-copy-src]').forEach((b) => b.addEventListener('click', () => copy(sourceUrl(), b)));
    const openAdd = () => { cancelClose($('#addModal')); $('#addModal').hidden = false; };
    $('#addSourceBtn').addEventListener('click', openAdd);
    $('#addSourceBtn2').addEventListener('click', openAdd);

    $$('[data-close]').forEach((el) => el.addEventListener('click', () => {
      closeModal();
      if (!$('#sheet').hidden) closeDetail();
    }));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('#addModal').hidden) closeModal();
      else if (!$('#sheet').hidden) closeDetail();
    });

    bindRipple();
    const clearBtn = $('#clearSearch');
    const syncClear = () => { if (clearBtn) clearBtn.hidden = !$('#q').value; };
    if (clearBtn) clearBtn.addEventListener('click', (e) => {
      e.preventDefault();
      $('#q').value = '';
      state.q = ''; state.page = 1;
      syncClear();
      renderGrid();
      $('#q').focus();
    });
    let t = 0;
    $('#q').addEventListener('input', (e) => {
      syncClear();
      clearTimeout(t);
      t = setTimeout(() => { state.q = e.target.value; state.page = 1; renderGrid(); }, 120);
    });
    $('#sort').addEventListener('change', (e) => { state.sort = e.target.value; state.page = 1; renderGrid(true); });
    const perSel = $('#perPage');
    if (perSel) perSel.addEventListener('change', (e) => {
      state.per = Number(e.target.value) || 24;
      state.page = 1;
      renderGrid(true);
    });
    const onlyNewBtn = $('#onlyNew');
    if (onlyNewBtn) onlyNewBtn.addEventListener('click', () => {
      state.onlyNew = !state.onlyNew;
      onlyNewBtn.setAttribute('aria-pressed', String(state.onlyNew));
      onlyNewBtn.classList.toggle('on', state.onlyNew);
      state.page = 1;
      renderGrid(true);
    });
    $$('[data-cat-jump]').forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      state.cat = 'all'; state.q = ''; state.page = 1; $('#q').value = '';
      renderChips(); renderGrid();
      $('#catalog').scrollIntoView({ behavior: 'smooth' });
    }));
  }

  /* ---------------- 启动 ---------------- */
  async function boot() {
    initTheme();
    bind();
    /* 每页条数：优先用用户选的；否则宽屏 24，窄屏 12 */
    const perSel = $('#perPage');
    if (perSel && window.matchMedia('(max-width:760px)').matches) {
      perSel.value = '12';
      state.per = 12;
    }
    try {
      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), 15000);
      const res = await fetch('data/apps.json', { cache: 'no-cache', signal: ctrl.signal });
      clearTimeout(timeout);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      state.data = await res.json();
    } catch (err) {
      $('#srcDesc').textContent = '数据加载失败：' + (err.name === 'AbortError' ? '加载超时，请刷新重试' : err.message) + '（请确认 data/apps.json 存在且格式正确）';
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
    /* Scroll reveal for the steps section (transform/opacity only). */
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
      }, { threshold: 0.15 });
      $$('.steps li, .sec-head').forEach((el) => { el.classList.add('reveal'); io.observe(el); });
    }

    const m = location.hash.match(/^#\/app\/(.+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (apps().some((a) => a.bundleIdentifier === id)) openDetail(id);
    }
  }

  boot();
})();
