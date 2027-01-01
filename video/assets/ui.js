/* ui.js — 公共 UI：页头 / 步骤条 / toast / 确认弹窗 / 状态徽章 */
'use strict';

const UI = {
  pid() { const id = new URLSearchParams(location.search).get('id'); if (!id) { location.href = 'list.html'; return null; } return id; },
  doc() {
    const id = this.pid(); if (!id) return null;
    const d = Core.load(id);
    /* 项目不存在：定时回列表，并立即终止本页脚本。
     * 只 return null 时各页会继续 render() 访问 doc.shots，在跳走前的 900ms 内抛一串 TypeError、页面空白闪烁。 */
    if (!d) { this.toast('项目不存在，已返回列表', 'error'); setTimeout(() => location.href = 'list.html', 900); throw new Error('项目不存在，正在返回列表'); }
    Core.markSeen(d); // 登记本页加载版本：其他页面更新后本页再保存会被拦截提示刷新，而不是整份覆盖
    this.setArchived(!!d.archived); // 归档只读：锁定本页 main 内全部写入类控件（见文件底部统一机制）
    // 按分镜编排段对齐分镜图与提示词数组（旧数据自动迁移到按段结构；仅内存对齐，落库由页面操作触发）
    (d.shots || []).forEach(s => { Core.alignStoryboards(s); Core.alignPrompts(s); });
    return d;
  },
  icons() { if (window.lucide) lucide.createIcons(); },
  usageKB() { try { return Math.round(NB.all().reduce((s, it) => s + String(it.value || '').length, 0) / 1024); } catch (e) { return 0; } },

  /* 存储状态徽章：online-only —— 已连接=实时读写 D1；待落库/冲突/未连接分别提示 */
  storageChipHTML() {
    const cfg = cloudCfg();
    if (cfg.enabled) {
      if (typeof SaveQ !== 'undefined' && SaveQ.hasConflict()) return '<span class="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs text-rose-700" data-name="storage-chip"><i data-lucide="alert-triangle" class="h-3.5 w-3.5" data-name="storage-chip-icon"></i>云端 D1 · 版本冲突，请刷新本页</span>';
      if (typeof SaveQ !== 'undefined' && SaveQ.pendingCount()) return '<span class="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs text-amber-700" data-name="storage-chip"><i data-lucide="loader-2" class="h-3.5 w-3.5 animate-spin" data-name="storage-chip-icon"></i>云端 D1 · ' + SaveQ.pendingCount() + ' 项待落库</span>';
      if (window.__cloudOffline) return '<span class="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs text-amber-700" data-name="storage-chip"><i data-lucide="cloud-off" class="h-3.5 w-3.5" data-name="storage-chip-icon"></i>云端 D1 · 连接失败</span>';
      return '<span class="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs text-emerald-700" data-name="storage-chip"><i data-lucide="cloud" class="h-3.5 w-3.5" data-name="storage-chip-icon"></i>云端 D1 · 实时</span>';
    }
    return '<span class="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs text-slate-500" data-name="storage-chip"><i data-lucide="cloud-off" class="h-3.5 w-3.5" data-name="storage-chip-icon"></i>未连接云端</span>';
  },
  refreshStorageChip() { const el = document.querySelector('[data-name="storage-chip"]'); if (el) { el.outerHTML = this.storageChipHTML(); this.icons(); } },
  cloudOfflineToast() { if (this._offlineToasted) return; this._offlineToasted = true; this.toast('云端连接失败：请检查网络或重新登录驾驶舱，数据未保存', 'error'); },

  header() {
    const el = document.getElementById('app-header'); if (!el) return;
    el.className = 'mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-sky-100 bg-white/80 px-5 py-4 shadow-sm';
    el.innerHTML = `
      <a href="list.html" class="flex items-center gap-3" data-name="header-home-link">
        <span class="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 to-indigo-500 text-white shadow" data-name="header-logo-box"><i data-lucide="bot" class="h-5 w-5" data-name="header-logo-icon"></i></span>
<span data-name="header-title-box"><span class="block text-sm font-bold text-slate-800" data-name="header-title">AI 视频工坊</span><span class="block text-[10px] tracking-widest text-sky-600" data-name="header-subtitle">AI VIDEO STUDIO</span></span>
      </a>
      <div class="ml-auto flex flex-wrap items-center gap-2" data-name="header-meta">
        <span id="ui-error-chip" data-name="error-chip-wrap">${this.errorChipHTML()}</span>
        ${this.storageChipHTML()}
        <a href="list.html" class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 hover:border-sky-300" data-name="header-list-link"><i data-lucide="folder-open" class="h-4 w-4" data-name="header-list-icon"></i>我的项目</a>
        <a href="settings.html" class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 hover:border-sky-300" data-name="header-settings-link"><i data-lucide="settings" class="h-4 w-4" data-name="header-settings-icon"></i>系统设置</a>
      </div>`;
    this.icons();
    if (cloudCfg().enabled && window.__cloudOffline) this.cloudOfflineToast();
  },

  stepper(doc, activeN) {
    const el = document.getElementById('app-stepper'); if (!el || !doc) return;
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    /* 与页面自己的权威判定同源：提示词用 Core.promptDone（全部段确认）、视频用 Core.videoStats（status=success）。
     * 之前只用 some(url)，任何一个镜头有 url 就亮绿，且失效后 url 仍在，改第 5 步后步骤条不会回退。 */
    const vstat = (Array.isArray(doc.shots) && doc.shots.length) ? Core.videoStats(doc) : { total: 0, ok: 0 };
    // 根据实际内容判断每步是否完成；过程展示第 3 步角色档案跳过、科普流量第 4 步产品资产跳过（视为完成）
    const stepDone = [
      !!(doc.basics && (doc.basics.productName || knowledge)),           // 1 项目基础
      !!(doc.script && doc.script.text),                                 // 2 脚本合规
      process || !!(doc.characters && doc.characters.some(c => c.name)) || !!(doc.character && doc.character.name),  // 3 角色档案
      knowledge || !!(doc.product && doc.product.assets && doc.product.assets.length), // 4 产品资产
      !!(doc.shots && doc.shots.length),                                 // 5 分镜编排
      !!(doc.shots && doc.shots.length && doc.shots.every(s => Core.promptDone(s))),  // 6 提示词（全部镜头确认）
      /* 7 分镜图：按第 5 步段数出齐全部「可用」段图才算完成（失效段图不算） */
      Core.storyboardProgress(doc).done,
      vstat.total > 0 && vstat.ok === vstat.total,                       // 8 视频生成（全部镜头成功）
      !!(doc.export && doc.export.lastExportAt)                          // 9 评审导出
    ];
    el.className = 'mb-4 overflow-x-auto rounded-2xl border border-sky-100 bg-white px-4 py-3 shadow-sm';
    el.innerHTML = '<ol class="flex min-w-[860px] items-center gap-1" data-name="stepper-list">' + STEPS.map(s => {
      const done = stepDone[s.n - 1];
      const active = s.n === activeN;
      const skipped = (process && s.n === 3) || (knowledge && s.n === 4);
      const cls = active ? 'bg-sky-600 text-white shadow' : done ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : 'bg-slate-50 text-slate-400 hover:bg-slate-100';
      const icon = done && !active ? '<i data-lucide="check" class="h-3 w-3" data-name="step-done-icon"></i>' : '';
      const short = skipped ? (s.n === 3 ? '角色(跳过)' : '产品(跳过)') : s.short;
      const title = skipped ? (s.n === 3 ? ' title="过程展示模式无人出镜，无需角色档案与定妆图"' : ' title="科普流量模式不卖货，无需产品资产"') : '';
      return `<li class="flex items-center gap-1" data-name="step-item-${s.n}"><a href="${s.href}?id=${encodeURIComponent(doc.id)}"${title} class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ${cls}" data-name="step-link-${s.n}">${icon}${s.n} ${short}</a>${s.n < 9 ? '<span class="text-slate-200" data-name="step-sep-${s.n}">›</span>' : ''}</li>`;
    }).join('') + '</ol>';
    this.icons();
  },

  badge(status) { const m = STATE_META[status] || STATE_META.draft; return `<span class="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs ${m.cls}" data-name="state-badge">${m.label}</span>`; },

  toast(msg, type) {
    const root = document.getElementById('ui-toast-root'); if (!root) { alert(msg); return; }
    const cls = type === 'error' ? 'border-rose-200 bg-rose-50 text-rose-700' : type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-sky-200 bg-sky-50 text-sky-700';
    const div = document.createElement('div');
    div.className = `max-w-sm rounded-xl border px-4 py-3 text-xs shadow-lg ${cls}`;
    div.setAttribute('data-name', 'toast-item');
    div.textContent = msg;
    root.appendChild(div);
    setTimeout(() => { div.remove(); }, 4200);
  },

  /* 确认弹窗：同一 #ui-modal-root 一次只承载一个弹窗。
   * 之前直接 root.innerHTML= 覆盖，若同时打开两个 confirm（或 modal 顶掉 confirm），
   * 上一个 Promise 永远不 resolve，调用流程永久卡在 await（按钮一直「生成中…」）。
   * 现在新弹窗会先按「取消」结束上一个，并支持点遮罩 / Esc 取消。 */
  _confirmResolve: null,
  _cancelConfirm() { if (this._confirmResolve) { const p = this._confirmResolve; this._confirmResolve = null; p(false); } },
  confirm({ title, body, ok = '确认', danger = false, requireToken = false }) {
    const self = this;
    return new Promise(resolve => {
      const root = document.getElementById('ui-modal-root'); if (!root) { resolve(window.confirm(title + '\n' + (body || ''))); return; }
      self._cancelConfirm();
      const wantToken = requireToken ? String((typeof cloudCfg === 'function' && cloudCfg().token) || localStorage.getItem('ai-workbench-v1-token') || '') : '';
      root.innerHTML = `
        <div class="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" data-name="confirm-overlay">
          <div class="w-full max-w-md rounded-2xl border border-sky-100 bg-white p-5 shadow-xl" data-name="confirm-dialog">
            <div class="mb-2 flex items-center gap-2 text-sm font-bold text-slate-800" data-name="confirm-title"><i data-lucide="${danger ? 'alert-triangle' : 'help-circle'}" class="h-4 w-4 ${danger ? 'text-rose-500' : 'text-sky-600'}" data-name="confirm-title-icon"></i>${Core.esc(title)}</div>
            <div class="mb-4 text-xs leading-5 text-slate-500" data-name="confirm-body">${body || ''}</div>
            ${requireToken ? '<div class="mb-4"><label class="mb-1 block text-xs font-medium text-rose-700" for="ui-confirm-token">请输入登录口令以确认此高危操作</label><input id="ui-confirm-token" data-name="confirm-token" type="password" autocomplete="off" class="w-full rounded-lg border border-rose-200 px-3 py-2 text-xs focus:border-rose-400 focus:outline-none" placeholder="登录口令"></div>' : ''}
            <div class="flex justify-end gap-2" data-name="confirm-actions">
              <button type="button" class="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs text-slate-600 hover:border-sky-300" data-name="confirm-cancel">取消</button>
              <button type="button" class="rounded-lg px-4 py-2 text-xs font-medium text-white ${danger ? 'bg-rose-600 hover:bg-rose-700' : 'bg-sky-600 hover:bg-sky-700'}" data-name="confirm-ok">${Core.esc(ok)}</button>
            </div>
          </div>
        </div>`;
      this.icons();
      let settled = false;
      const done = v => {
        if (settled) return;
        settled = true;
        if (self._confirmResolve === done) self._confirmResolve = null;
        try { document.removeEventListener('keydown', onKey); } catch (e) { /* 忽略 */ }
        root.innerHTML = '';
        resolve(v);
      };
      const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); done(false); } };
      self._confirmResolve = done;
      document.addEventListener('keydown', onKey);
      const overlay = root.querySelector('[data-name="confirm-overlay"]');
      if (overlay) overlay.onclick = e => { if (e.target === e.currentTarget) done(false); };
      const okBtn = root.querySelector('[data-name="confirm-ok"]');
      if (requireToken) {
        const inp = root.querySelector('[data-name="confirm-token"]');
        okBtn.disabled = true; okBtn.classList.add('opacity-40', 'cursor-not-allowed');
        inp.addEventListener('input', () => {
          okBtn.disabled = inp.value.trim() !== wantToken;
          okBtn.classList.toggle('opacity-40', okBtn.disabled);
        });
        inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !okBtn.disabled) okBtn.click(); });
        setTimeout(() => inp.focus(), 50);
      }
      root.querySelector('[data-name="confirm-cancel"]').onclick = () => done(false);
      okBtn.onclick = () => done(true);
    });
  },

  modal(html) {
    const root = document.getElementById('ui-modal-root'); if (!root) return;
    this._cancelConfirm(); // 别把正在等待的 confirm Promise 顶成永不 resolve
    root.innerHTML = `<div class="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-4" data-name="modal-overlay"><div class="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-sky-100 bg-white p-5 shadow-xl" data-name="modal-box">${html}<div class="mt-4 flex justify-end" data-name="modal-close-row"><button type="button" class="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs text-slate-600 hover:border-sky-300" data-name="modal-close-btn">关闭</button></div></div></div>`;
    this.icons();
    root.querySelector('[data-name="modal-close-btn"]').onclick = () => { root.innerHTML = ''; };
  },
  closeModal() { this._cancelConfirm(); const root = document.getElementById('ui-modal-root'); if (root) root.innerHTML = ''; },
  /* 图片灯箱：点击放大原图，点任意处或 Esc 关闭，不跳转页面 */
  imgView(url) {
    const root = document.getElementById('ui-modal-root'); if (!root || !url) return;
    this._cancelConfirm();
    root.innerHTML = `<div class="fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-slate-900/85 p-4" data-name="imgview-overlay"><img src="${Core.esc(url)}" alt="放大图" class="max-h-[92vh] max-w-[92vw] rounded-lg object-contain shadow-2xl" data-name="imgview-img"></div>`;
    const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); };
    const onKey = ev => { if (ev.key === 'Escape') close(); };
    root.querySelector('[data-name="imgview-overlay"]').onclick = close;
    document.addEventListener('keydown', onKey);
  },

  /* ---------- 全局异常提示：logError 即时横幅（不自动消失）+ 页头异常入口 ----------
   * 只有真异常（AI 截断/空返回、请求失败、转存失败等）才会：
   * ① 页面顶部弹琥珀色横幅，写明异常内容，点「查看详情」看完整记录，点「知道了」才消失；
   * ② 页头出现「异常 N」红色计数，随时可点开回看，不用去设置页翻日志。
   * 已自动处理且不影响结果的诊断（如 JSON 自动修复）走 Core.logNotice，只入日志供回看，不打扰。 */
  _errSeen: 0,
  errorChipHTML() {
    const n = Core.getErrLogs().length;
    if (!n) return '';
    return '<button type="button" class="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs text-rose-700 hover:bg-rose-100" data-name="error-chip" title="点击查看异常详情"><i data-lucide="alert-triangle" class="h-3.5 w-3.5" data-name="error-chip-icon"></i>异常 ' + n + '</button>';
  },
  refreshErrorChip() { const el = document.getElementById('ui-error-chip'); if (el) { el.innerHTML = this.errorChipHTML(); this.icons(); } },
  showErrModal() {
    const logs = Core.allLogs().slice().reverse();
    const nErr = Core.getErrLogs().length;
    const rows = logs.length ? logs.map(l => {
      const notice = l.level === 'notice';
      return '<div class="rounded-lg border ' + (notice ? 'border-sky-100 bg-sky-50/50' : 'border-slate-100 bg-slate-50/60') + ' px-3 py-2" data-name="errlog-row"><div class="flex flex-wrap items-center gap-2 text-[11px] text-slate-400"><span>' + Core.fmt(l.at) + '</span><span class="' + (notice ? 'text-sky-600' : 'text-rose-600') + '">' + (notice ? '提示' : '异常') + '</span><span class="text-indigo-600">' + Core.esc(l.step || l.page || '') + '</span>' + (l.action ? '<span class="text-sky-600">' + Core.esc(l.action) + '</span>' : '') + '<span class="font-medium text-slate-500">' + Core.esc(l.scope || '') + '</span></div><div class="mt-0.5 text-xs leading-5 text-slate-700">' + Core.esc(l.message || '') + '</div>' + (l.extra ? '<div class="mt-0.5 break-all text-[10px] leading-4 text-slate-400">' + Core.esc(l.extra) + '</div>' : '') + '</div>';
    }).join('') : '<p class="py-6 text-center text-xs text-slate-400">暂无日志记录</p>';
    this.modal('<h3 class="mb-1 text-sm font-bold text-slate-800">日志详情（最近 ' + logs.length + ' 条：异常 ' + nErr + ' / 提示 ' + (logs.length - nErr) + '，本机记录）</h3><p class="mb-3 text-[11px] leading-4 text-slate-400">蓝色「提示」是系统已自动处理、不影响结果的诊断记录（如 AI 输出 JSON 自动修复），不弹横幅、不计入页头异常数；红色「异常」请按提示操作或重试。</p><div class="grid max-h-[55vh] gap-2 overflow-y-auto" data-name="errlog-list">' + rows + '</div><div class="mt-3 flex justify-end gap-2"><button type="button" class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 hover:border-sky-300" data-name="errlog-copy"><i data-lucide="copy" class="h-3.5 w-3.5" data-name="errlog-copy-icon"></i>复制日志</button><button type="button" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-600 hover:bg-rose-100" data-name="errlog-clear">清空日志</button></div>');
  },
  _onError(detail) {
    this._errSeen++;
    this.refreshErrorChip();
    let bar = document.getElementById('ui-error-banner');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'ui-error-banner';
      bar.setAttribute('data-name', 'error-banner');
      bar.className = 'fixed left-1/2 top-3 z-50 w-[min(92vw,560px)] -translate-x-1/2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 shadow-lg';
      document.body.appendChild(bar);
    }
    const msg = String(detail && detail.message || '未知异常');
    const ctx = [detail && (detail.step || detail.page), detail && detail.action, detail && detail.scope].filter(Boolean).map(Core.esc).join(' · ');
    bar.innerHTML = '<div class="flex items-start gap-2"><i data-lucide="alert-triangle" class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" data-name="error-banner-icon"></i><div class="min-w-0 flex-1 text-xs leading-5 text-amber-800"><b>检测到异常' + (this._errSeen > 1 ? '（本页第 ' + this._errSeen + ' 次）' : '') + '：</b>' + (ctx ? '<div class="text-[11px] font-medium text-amber-600">' + ctx + '</div>' : '') + Core.esc(msg.length > 160 ? msg.slice(0, 160) + '…' : msg) + '<div class="mt-1.5 flex gap-2"><button type="button" class="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-700 hover:bg-amber-100" data-name="error-banner-detail">查看详情</button><button type="button" class="rounded-lg px-2.5 py-1 text-[11px] text-amber-600 hover:text-amber-800" data-name="error-banner-dismiss">知道了</button></div></div></div>';
    this.icons();
  },

  /* ---------- 可搜索下拉（音色库 100+ 项支持模糊查询） ----------
   * 原 <select> 保留在 DOM 作为取值与事件载体（隐藏）：页面原有 .value 读写 / change 监听零改动
   * （value 属性拦截同步显示，MutationObserver 监听选项重建）。
   * 面板：搜索框 + 滚动列表，按 名称/定位/简介/关键词 模糊过滤（忽略大小写与空格，多关键词空格分隔须全部命中）；
   * 置顶音色排最前带「置顶」标；支持 ↑↓/Enter/Esc 与点击外部关闭；手机端搜索框 16px 防 iOS 缩放。 */
  searchableSelect(select) {
    if (!select || select.dataset.comboInit) return;
    select.dataset.comboInit = '1';
    if (!document.getElementById('ui-combo-style')) {
      const st = document.createElement('style');
      st.id = 'ui-combo-style';
      st.textContent = '@media (max-width:640px){[data-name="combo-search"]{font-size:16px !important;}}';
      document.head.appendChild(st);
    }
    const wrap = document.createElement('div');
    wrap.setAttribute('data-name', 'combo-wrap');
    wrap.className = select.classList.contains('w-full') ? 'relative w-full' : 'relative inline-block';
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);
    select.style.display = 'none';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-name', 'combo-button');
    btn.className = select.className + ' flex items-center justify-between gap-2 text-left' + (select.classList.contains('w-full') ? '' : ' max-w-[260px]');
    const panel = document.createElement('div');
    panel.setAttribute('data-name', 'combo-panel');
    panel.className = 'absolute left-0 top-full z-30 mt-1 hidden w-full min-w-[280px] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg';
    panel.innerHTML = '<input type="text" data-name="combo-search" placeholder="搜索：名称 / 定位 / 简介关键词" class="w-full border-b border-slate-100 px-3 py-2 text-sm focus:outline-none"><div data-name="combo-list" class="max-h-60 overflow-y-auto"></div>';
    wrap.appendChild(btn);
    wrap.appendChild(panel);
    const search = panel.querySelector('[data-name="combo-search"]');
    const listEl = panel.querySelector('[data-name="combo-list"]');
    let items = [], active = -1, searchTimer = 0;
    const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');
    /* 音色索引每次渲染只建一次：旧实现对每个选项各调一次 voiceList()（每次全量 JSON.parse prefs + 规范化排序 + O(n) find），
     * 500+ 音色时一次开面板要上千次全量解析，主线程卡死数秒（用户报「点击半天没反应」） */
    let voiceMap = new Map();
    const meta = (name) => voiceMap.get(name) || null;
    /* 行内试听：播该音色样本但不改变选中值；再点停止；切换 / 关面板自动停 */
    let previewAudio = null, playingName = '';
    const playBtnEl = (name) => Array.from(listEl.querySelectorAll('[data-play]')).find(b => b.getAttribute('data-play') === name) || null;
    const refreshPlayBtn = (name) => { const b = playBtnEl(name); if (b) b.textContent = playingName === name ? '停止' : '试听'; };
    const stopPreview = () => { if (previewAudio) { try { previewAudio.pause(); } catch (e) { } previewAudio = null; } const old = playingName; playingName = ''; if (old) refreshPlayBtn(old); };
    const togglePlay = (name) => {
      if (playingName === name) { stopPreview(); return; }
      stopPreview();
      const m = meta(name);
      const url = m && m.sample && m.sample.url;
      if (!url) { this.toast('音色「' + name + '」没有试音样本，请到音色库上传后再试听', 'error'); return; }
      const a = new Audio(url);
      previewAudio = a; playingName = name; refreshPlayBtn(name);
      a.onended = () => { if (previewAudio === a) stopPreview(); };
      a.onerror = () => { if (previewAudio === a) { stopPreview(); this.toast('试听失败：样本链接不可访问或不是音频直链', 'error'); } };
      a.play().catch(() => { if (previewAudio === a) { stopPreview(); this.toast('试听失败：样本链接不可访问或浏览器拦截了播放', 'error'); } });
    };
    const label = () => { const o = select.options[select.selectedIndex]; return o ? o.textContent : (select.options[0] ? select.options[0].textContent : '请选择'); };
    const syncBtn = () => { btn.innerHTML = '<span class="min-w-0 truncate">' + Core.esc(label()) + '</span><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-4 w-4 shrink-0 text-slate-400" data-name="combo-chevron"><path d="m6 9 6 6 6-6"/></svg>'; };
    const CAP = 100; /* 渲染行数上限：500+ 音色全量渲染慢；置顶已排最前，其余靠搜索缩小 */
    const render = () => {
      voiceMap = new Map(Core.voiceList().map(v => [v.name, v]));
      const tokens = String(search.value || '').trim().split(/\s+/).filter(Boolean).map(norm);
      const matched = Array.from(select.options).filter(o => {
        if (!o.value) return true; /* 「未设置」始终可见 */
        const m = meta(o.value);
        const hay = norm([o.value, m && m.role, m && m.intro, m && m.gender, m && m.age, (m && m.keywords || []).join(' ')].join(' '));
        return tokens.every(t => hay.includes(t));
      });
      const total = matched.length;
      items = matched.slice(0, CAP);
      if (active < 0 || active >= items.length) active = items.length ? 0 : -1;
      const noHit = tokens.length && items.every(o => !o.value); /* 有关键词但无任何音色命中：保留「未设置」并提示 */
      listEl.innerHTML = (items.length ? items.map((o, i) => {
        const m = o.value ? meta(o.value) : null;
        const hint = m ? [m.role, m.intro].filter(Boolean).join(' · ') : '';
        const pin = m && m.pinned ? '<span class="ml-1 rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-700">置顶</span>' : '';
        const sel = o.value === select.value;
        const play = m && m.sample && m.sample.url ? '<button type="button" data-play="' + Core.esc(o.value) + '" data-name="combo-play" title="试听该音色样本（不改变选择）" class="ml-auto shrink-0 rounded border border-emerald-200 px-1.5 py-0.5 text-[10px] font-normal text-emerald-600 hover:bg-emerald-50">' + (playingName === o.value ? '停止' : '试听') + '</button>' : '';
        return '<div data-i="' + i + '" data-name="combo-item" class="block w-full cursor-pointer px-3 py-2 text-left text-xs ' + (i === active ? 'bg-sky-50 ' : '') + (sel ? 'font-medium text-sky-700' : 'text-slate-700') + ' hover:bg-sky-50"><span class="flex items-center gap-1.5"><span class="min-w-0 truncate">' + Core.esc(o.textContent) + pin + '</span>' + play + '</span>' + (hint ? '<span class="block truncate text-[10px] text-slate-400">' + Core.esc(hint.slice(0, 50)) + '</span>' : '') + '</div>';
      }).join('') : '') + (noHit || !items.length ? '<p class="px-3 py-3 text-center text-xs text-slate-400">无匹配音色，换个关键词试试</p>' : '') + (total > items.length ? '<p class="border-t border-slate-100 px-3 py-2 text-center text-[10px] text-slate-400">共 ' + total + ' 个匹配，仅显示前 ' + items.length + ' 个，输入关键词缩小范围</p>' : '');
    };
    /* 方向键只移动高亮，不重建整列表（每按一键重建数百行是卡顿来源之一） */
    const setActive = (i) => {
      if (i === active || i < 0 || i >= items.length) return;
      const prev = listEl.querySelector('[data-i="' + active + '"]');
      if (prev && prev.classList) prev.classList.remove('bg-sky-50');
      active = i;
      const el = listEl.querySelector('[data-i="' + active + '"]');
      if (el) { if (el.classList) el.classList.add('bg-sky-50'); if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest' }); }
    };
    const open = () => { clearTimeout(searchTimer); searchTimer = 0; panel.classList.remove('hidden'); search.value = ''; active = -1; render(); search.focus(); };
    const close = () => { stopPreview(); panel.classList.add('hidden'); };
    const pick = (i) => {
      const o = items[i]; if (!o) return;
      select.value = o.value; /* 经 value 拦截器同步显示 */
      select.dispatchEvent(new Event('change', { bubbles: true })); /* 触发页面原有联动与保存 */
      close(); btn.focus();
    };
    btn.onclick = () => { panel.classList.contains('hidden') ? open() : close(); };
    search.addEventListener('input', () => { active = -1; clearTimeout(searchTimer); searchTimer = setTimeout(render, 120); });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(active + 1, items.length - 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(active - 1, 0)); }
      else if (e.key === 'Enter') { e.preventDefault(); if (searchTimer) { clearTimeout(searchTimer); searchTimer = 0; render(); } if (active >= 0) pick(active); }
      else if (e.key === 'Escape') { close(); btn.focus(); }
    });
    listEl.addEventListener('click', (e) => {
      const p = e.target.closest ? e.target.closest('[data-play]') : null;
      if (p) { togglePlay(p.getAttribute('data-play')); return; } /* 行内试听：不选中该行 */
      const b = e.target.closest ? e.target.closest('[data-i]') : null; if (b) pick(Number(b.getAttribute('data-i')));
    });
    document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) close(); });
    /* value 属性拦截：页面代码直接 select.value=xx 时同步按钮显示 */
    const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), 'value');
    if (d && d.set) Object.defineProperty(select, 'value', { configurable: true, get() { return d.get.call(select); }, set(v) { d.set.call(select, v); syncBtn(); } });
    /* 选项重建（innerHTML 重填）后同步显示 */
    if (typeof MutationObserver !== 'undefined') new MutationObserver(() => syncBtn()).observe(select, { childList: true });
    syncBtn();
  },

  needFdaiKey() {
    const p = Core.activeImgProfile();
    if (!p) { this.toast('请先在「设置」页添加并启用图片配置', 'error'); return false; }
    /* 旧数据迁移 / 导入项目包可能带来空请求地址：不拦住会 fetch 到当前 HTML 页，报「接口返回格式异常」这类莫名其妙的错 */
    if (!String(p.baseUrl || '').trim()) { this.toast('图片配置缺少「请求地址」，请在「设置」页补全', 'error'); return false; }
    return true;
  },
  needImgProfile() { return this.needFdaiKey(); },
  needVideoProfile(modelId) {
    /* 按模型解析所属厂商（必选绑定）：未绑定 / 绑定配置已删除都明确报错，引导去模型管理绑定 */
    const p = Core.videoProfileForModel(modelId || '');
    if (!p) { this.toast('该模型未绑定可用厂商：请在「设置→模型管理」为其选择所属厂商', 'error'); return false; }
    if (!String(p.baseUrl || '').trim()) { this.toast('视频配置「' + (p.name || '') + '」缺少「请求地址」，请在「设置」页补全', 'error'); return false; }
    return true;
  },
  imgFail(el) { el.onerror = null; el.src = 'https://placehold.co/400x300/fef2f2/b91c1c?text=Link+Expired'; },
  busy(btn, on, text) { if (!btn) return; if (on) { btn.dataset.old = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<i data-lucide="loader-2" class="h-4 w-4 animate-spin" data-name="busy-icon"></i>${text || '处理中…'}`; } else { btn.disabled = false; btn.innerHTML = btn.dataset.old || btn.innerHTML; } this.icons(); }
};

/* 全局图片灯箱（11 个页面共用）：凡带 data-lightbox 的 <img> 点击即页内放大，点任意处 / Esc 关闭，不跳转页面 */
document.addEventListener('click', ev => {
  const img = ev.target && ev.target.closest ? ev.target.closest('img[data-lightbox]') : null;
  if (img && img.getAttribute('src')) UI.imgView(img.getAttribute('src'));
});

/* 全局按钮防重复点击（11 个页面共用 ui.js，一处生效）：
 * 捕获阶段拦截 <button> 点击，同一按钮 GAP 毫秒内只响应一次，挡住连点/双击导致的重复生成、重复提交、重复写入。
 * 用事件委托而非逐个改按钮：动态生成的按钮也自动覆盖；且不修改 disabled / innerHTML，
 * 完全兼容 UI.busy 的异步禁用与恢复，也不影响跳页链接与确认弹窗按钮。
 * 双保险：WeakMap 按 DOM 元素记录 + 按按钮指纹（data-* / id / 文案）记录。
 * 页面普遍用 innerHTML 重渲染卡片，重建后的按钮是新 DOM 元素，只靠 WeakMap 会漏掉「点一次→重渲染→立刻再点」；
 * 指纹跨重建稳定，覆盖这种连点。个别需要连点的按钮可加 data-noguard 属性豁免。 */
(function () {
  const GAP = 600;
  const last = new WeakMap();
  let lastFp = '', lastAt = 0;
  const fp = btn => {
    const attrs = Array.from(btn.attributes || [])
      .filter(a => /^data-/.test(a.name) && a.name !== 'data-busy' && a.name !== 'data-noguard')
      .map(a => a.name + '=' + a.value).sort().join('|');
    const key = attrs + (btn.id ? '|#' + btn.id : '');
    /* 无稳定标识时不启用指纹兜底，退化为只按 DOM 元素节流，避免把一堆无属性按钮互相误锁 */
    if (!key) return '';
    return key + '|' + String(btn.textContent || '').trim().slice(0, 24);
  };
  document.addEventListener('click', function (e) {
    const t = e.target;
    const btn = t && t.closest ? t.closest('button') : null;
    if (!btn || btn.disabled || (btn.hasAttribute && btn.hasAttribute('data-noguard'))) return;
    const now = Date.now();
    const prev = last.get(btn) || 0;
    const key = fp(btn);
    if (now - prev < GAP || (key && key === lastFp && now - lastAt < GAP)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    last.set(btn, now);
    lastFp = key; lastAt = now;
  }, true);
})();

/* 流程页底部操作条：窄屏强制「上一步 / 下一步」同一行——主操作（ml-auto）靠右不缩，次要让位截断，避免 flex-wrap 折成两行。 */
(function () {
  if (typeof document === 'undefined' || document.getElementById('ui-actionbar-style')) return;
  const st = document.createElement('style');
  st.id = 'ui-actionbar-style';
  st.textContent = '@media (max-width:640px){'
    + '[data-name="action-bar"]{flex-wrap:nowrap !important;gap:8px !important;padding-left:12px !important;padding-right:12px !important;}'
    + '[data-name="action-bar"]>a,[data-name="action-bar"]>button{padding-left:10px !important;padding-right:10px !important;font-size:12px !important;min-width:0 !important;white-space:nowrap !important;}'
    + '[data-name="action-bar"]>:not(.ml-auto){flex:0 1 auto !important;overflow:hidden !important;}'
    + '[data-name="action-bar"]>.ml-auto{flex-shrink:0 !important;}'
    + '[data-name="action-bar"] svg{flex-shrink:0 !important;}'
    + '[data-name="sel-count"],[data-name="confirm-progress"]{display:none !important;}'
    + '}';
  document.head.appendChild(st);
})();

/* 归档只读：项目页 main 内容区所有「写入类」控件统一禁用，仅放行只读浏览 / 导航控件。
 * UI.doc() 载入文档时按 doc.archived 自动登记（setup 页新建项目另行登记）：
 *  - 按钮 / 下拉 / 勾选 / 数字 / 文件框置 disabled；文本 / 多行 / URL 框置 readOnly（保留可读可复制）；
 *  - 动态重渲染的控件由 MutationObserver 补锁，observer 仅归档期间挂载，非归档项目零开销；
 *  - 捕获阶段点击拦截兜底：observer 生效前的瞬时点击也触发不了写入，统一提示先取消归档；
 *  - 只读控件（展开收起 / 试听 / 筛选 / 查看快照 / 切换查看角色 / 下一步导航）在 KEEP 白名单内放行；
 *  - 页头 / 步骤条 / 弹窗 / toast 在 main 之外不受影响；漏网写入仍由 Core.save 归档校验 + 全局兜底接住。 */
(function () {
  const KEEP = '#btn-next,#btn-confirm,#btn-lock,'                                                  // 下一步（归档时纯浏览跳转）
    + '#btn-idea-open,#btn-idea-close,[data-cancel],'                                               // setup 查看 / 关闭选题面板
    + '[data-view],'                                                                                // script 查看快照
    + '#btn-voice-play,#btn-more,#btn-more-gen,[data-switch],[data-recodetail],#btn-reco-toggle,'   // character 试听 / 展开 / 切换查看
    + '[data-sf],'                                                                                  // product 资产筛选
    + '[data-toggle-shot],[data-toggle-seg]';                                                       // shots 展开收起
  const TIP = '项目已归档（只读）：如需修改请先在列表取消归档';
  const CTRL = 'button,input,select,textarea';
  let archived = false, mo = null;
  const isText = (el) => el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'url' || el.type === 'search'));
  const lockEl = (el) => {
    if (!el.closest || !el.closest('main')) return;   // 只锁 main 内容区，放行页头 / 步骤条 / 弹窗 / toast
    if (el.matches(KEEP)) return;                      // 只读浏览 / 导航控件放行
    if (isText(el)) { el.readOnly = true; el.classList.add('cursor-default'); el.title = TIP; }
    else { el.disabled = true; el.classList.add('opacity-40', 'cursor-not-allowed'); el.title = TIP; }
  };
  const lock = (root) => {
    if (!archived || !root || root.nodeType !== 1) return;
    const list = root.matches(CTRL) ? [root] : [];
    list.push(...root.querySelectorAll(CTRL));
    list.forEach(lockEl);
  };
  UI.setArchived = (flag) => {
    archived = !!flag;
    if (mo) { mo.disconnect(); mo = null; }
    if (!archived) return;
    lock(document.body);
    mo = new MutationObserver(muts => { for (const m of muts) for (const n of m.addedNodes) lock(n); });
    mo.observe(document.body, { childList: true, subtree: true });
  };
  document.addEventListener('click', (e) => {
    if (!archived) return;
    const el = e.target && e.target.closest ? e.target.closest(CTRL) : null;
    if (!el || !el.closest('main') || el.matches(KEEP) || isText(el)) return;
    e.preventDefault(); e.stopPropagation();
    UI.toast(TIP, 'error');
  }, true);
})();

/* 全局异常提示接线：Core.logError 广播 → 横幅 + 页头计数；点击统一走事件委托（动态重渲染后仍生效） */
(function () {
  if (typeof window === 'undefined') return;
  window.addEventListener('alien-error', (e) => { try { UI._onError(e.detail); } catch (err) { /* 提示失败不影响主流程 */ } });
  /* 归档只读全局兜底：页面按钮未 try/catch 接住的归档写入拒绝，统一转友好 toast，不再抛未捕获异常 */
  const archivedNet = (err) => !!(err && err.code === 'ARCHIVED_READONLY');
  window.addEventListener('error', (e) => { if (archivedNet(e.error)) { e.preventDefault(); UI.toast(e.error.message, 'error'); } });
  window.addEventListener('unhandledrejection', (e) => { if (archivedNet(e.reason)) { e.preventDefault(); UI.toast(e.reason.message, 'error'); } });
  document.addEventListener('click', async (e) => {
    const t = e.target && e.target.closest ? e.target.closest('[data-name="error-chip"],[data-name="errlog-clear"],[data-name="errlog-copy"],[data-name="error-banner-detail"],[data-name="error-banner-dismiss"]') : null;
    if (!t) return;
    const name = t.getAttribute('data-name');
    if (name === 'error-chip' || name === 'error-banner-detail') {
      if (name === 'error-banner-detail') { const bar = document.getElementById('ui-error-banner'); if (bar) bar.remove(); }
      UI.showErrModal();
    } else if (name === 'error-banner-dismiss') {
      const bar = document.getElementById('ui-error-banner'); if (bar) bar.remove();
    } else if (name === 'errlog-copy') {
      /* 复制日志：异常 + 诊断提示混排，与设置页「复制日志」同一文本口径；剪贴板不可用时降级下载 txt */
      if (!Core.allLogs().length) { UI.toast('暂无日志记录', 'error'); return; }
      const text = Core.allLogsText();
      try { await navigator.clipboard.writeText(text); UI.toast('日志已复制，可直接粘贴反馈', 'success'); }
      catch (err) { Core.download('video-errlog.txt', text, 'text/plain'); UI.toast('剪贴板不可用，已改为下载日志文件', 'success'); }
    } else if (name === 'errlog-clear') {
      Core.clearErrLogs(); Core.clearDiagLogs(); UI.refreshErrorChip(); UI.closeModal();
      const bar = document.getElementById('ui-error-banner'); if (bar) bar.remove();
      UI.toast('日志已清空', 'success');
    }
  });
})();
