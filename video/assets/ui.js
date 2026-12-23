/* ui.js — 公共 UI：页头 / 步骤条 / toast / 确认弹窗 / 状态徽章 */
'use strict';

const UI = {
  pid() { const id = new URLSearchParams(location.search).get('id'); if (!id) { location.href = 'list.html'; return null; } return id; },
  doc() {
    const id = this.pid(); if (!id) return null;
    const d = Core.load(id);
    if (!d) { this.toast('项目不存在，已返回列表', 'error'); setTimeout(() => location.href = 'list.html', 900); return null; }
    Core.markSeen(d); // 登记本页加载版本：其他页面更新后本页再保存会被拦截提示刷新，而不是整份覆盖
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
        ${this.storageChipHTML()}
        <a href="list.html" class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 hover:border-sky-300" data-name="header-list-link"><i data-lucide="folder-open" class="h-4 w-4" data-name="header-list-icon"></i>我的项目</a>
        <a href="settings.html" class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 hover:border-sky-300" data-name="header-settings-link"><i data-lucide="settings" class="h-4 w-4" data-name="header-settings-icon"></i>设置</a>
      </div>`;
    this.icons();
    if (cloudCfg().enabled && window.__cloudOffline) this.cloudOfflineToast();
  },

  stepper(doc, activeN) {
    const el = document.getElementById('app-stepper'); if (!el || !doc) return;
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    // 根据实际内容判断每步是否完成；过程展示第 3 步角色档案跳过、科普流量第 4 步产品资产跳过（视为完成）
    const stepDone = [
      !!(doc.basics && (doc.basics.productName || knowledge)),           // 1 项目基础
      !!(doc.script && doc.script.text),                                 // 2 脚本合规
      process || !!(doc.characters && doc.characters.some(c => c.name)) || !!(doc.character && doc.character.name),  // 3 角色档案
      knowledge || !!(doc.product && doc.product.assets && doc.product.assets.length), // 4 产品资产
      !!(doc.shots && doc.shots.length),                                 // 5 分镜编排
      !!(doc.shots && doc.shots.some(s => s.prompt && s.prompt.text)),   // 6 提示词
      !!(doc.shots && doc.shots.some(s => s.storyboard && s.storyboard.url)), // 7 分镜图
      !!(doc.shots && doc.shots.some(s => s.video && s.video.url)),      // 8 视频生成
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

  confirm({ title, body, ok = '确认', danger = false }) {
    return new Promise(resolve => {
      const root = document.getElementById('ui-modal-root'); if (!root) { resolve(window.confirm(title + '\n' + (body || ''))); return; }
      root.innerHTML = `
        <div class="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" data-name="confirm-overlay">
          <div class="w-full max-w-md rounded-2xl border border-sky-100 bg-white p-5 shadow-xl" data-name="confirm-dialog">
            <div class="mb-2 flex items-center gap-2 text-sm font-bold text-slate-800" data-name="confirm-title"><i data-lucide="${danger ? 'alert-triangle' : 'help-circle'}" class="h-4 w-4 ${danger ? 'text-rose-500' : 'text-sky-600'}" data-name="confirm-title-icon"></i>${Core.esc(title)}</div>
            <div class="mb-4 text-xs leading-5 text-slate-500" data-name="confirm-body">${body || ''}</div>
            <div class="flex justify-end gap-2" data-name="confirm-actions">
              <button type="button" class="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs text-slate-600 hover:border-sky-300" data-name="confirm-cancel">取消</button>
              <button type="button" class="rounded-lg px-4 py-2 text-xs font-medium text-white ${danger ? 'bg-rose-600 hover:bg-rose-700' : 'bg-sky-600 hover:bg-sky-700'}" data-name="confirm-ok">${Core.esc(ok)}</button>
            </div>
          </div>
        </div>`;
      this.icons();
      root.querySelector('[data-name="confirm-cancel"]').onclick = () => { root.innerHTML = ''; resolve(false); };
      root.querySelector('[data-name="confirm-ok"]').onclick = () => { root.innerHTML = ''; resolve(true); };
    });
  },

  modal(html) {
    const root = document.getElementById('ui-modal-root'); if (!root) return;
    root.innerHTML = `<div class="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-4" data-name="modal-overlay"><div class="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-sky-100 bg-white p-5 shadow-xl" data-name="modal-box">${html}<div class="mt-4 flex justify-end" data-name="modal-close-row"><button type="button" class="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs text-slate-600 hover:border-sky-300" data-name="modal-close-btn">关闭</button></div></div></div>`;
    this.icons();
    root.querySelector('[data-name="modal-close-btn"]').onclick = () => { root.innerHTML = ''; };
  },
  closeModal() { const root = document.getElementById('ui-modal-root'); if (root) root.innerHTML = ''; },

  needFdaiKey() {
    if (!Core.activeImgProfile()) { this.toast('请先在「设置」页添加并启用图片配置', 'error'); return false; }
    return true;
  },
  needImgProfile() { return this.needFdaiKey(); },
  needVideoProfile() {
    if (!Core.activeVideoProfile()) { this.toast('请先在「设置」页添加并启用视频配置', 'error'); return false; }
    return true;
  },
  imgFail(el) { el.onerror = null; el.src = 'https://placehold.co/400x300/fef2f2/b91c1c?text=Link+Expired'; },
  busy(btn, on, text) { if (!btn) return; if (on) { btn.dataset.old = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<i data-lucide="loader-2" class="h-4 w-4 animate-spin" data-name="busy-icon"></i>${text || '处理中…'}`; } else { btn.disabled = false; btn.innerHTML = btn.dataset.old || btn.innerHTML; } this.icons(); }
};

/* 全局按钮防重复点击（11 个页面共用 ui.js，一处生效）：
 * 捕获阶段拦截 <button> 点击，同一按钮 GAP 毫秒内只响应一次，挡住连点/双击导致的重复生成、重复提交、重复写入。
 * 用事件委托而非逐个改按钮：动态生成的按钮也自动覆盖；且不修改 disabled / innerHTML，
 * 完全兼容 UI.busy 的异步禁用与恢复，也不影响跳页链接与确认弹窗按钮。
 * 个别需要连点的按钮可加 data-noguard 属性豁免。 */
(function () {
  const GAP = 600;
  const last = new WeakMap();
  document.addEventListener('click', function (e) {
    const t = e.target;
    const btn = t && t.closest ? t.closest('button') : null;
    if (!btn || btn.disabled || (btn.hasAttribute && btn.hasAttribute('data-noguard'))) return;
    const now = Date.now();
    const prev = last.get(btn) || 0;
    if (now - prev < GAP) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    last.set(btn, now);
  }, true);
})();
