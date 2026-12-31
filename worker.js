/**
 * 电商数据驾驶舱 · Cloudflare Workers 入口（同时承载 AI 带货视频工坊）
 * - 静态资源（index.html、video/*.html 等）由 ASSETS 绑定提供
 * - /api/data 提供驾驶舱云端存储（D1），请求头 X-Access-Token 校验访问口令
 * - /api/kv、/api/kv/bulk、/api/health 提供视频工坊云端 KV 存储（同一 D1 库的独立 kv 表），
 *   口令沿用 ACCESS_TOKEN；视频工坊页面入口为 /video/list.html
 * - /api/media/transfer 提供媒体转存：拉取生成接口临时 URL（或本机 base64）流式写入 R2，
 *   返回永久 URL；D1 项目文档只存永久 URL
 * - /api/media/delete 提供媒体物理删除：重新生成 / 删图 / 删项目时清理 R2 旧文件，节省存储空间
 * - /api/media/stats 提供 R2 存储用量统计：绑定 list() 汇总桶内文件总大小，供设置页「查询总存储」
 * - /api/media/orphans 提供孤儿文件清理：R2 中存在但 D1 任何记录都不再引用的文件，先预览后删除
 *
 * 必需环境：
 *   DB           — D1 数据库绑定（wrangler.toml [[d1_databases]] binding = "DB"）
 *   MEDIA        — R2 桶绑定（wrangler.toml [[r2_buckets]] binding = "MEDIA"，桶 video-studio）
 *   R2_PUBLIC_BASE — R2 公共访问地址（wrangler.toml [vars]，桶的 Public Development URL）
 *   ACCESS_TOKEN — 访问口令（Dashboard → Worker → Settings → Variables and Secrets，类型 Secret）
 *
 * 存储设计：每个视频号的数据 JSON 按 20 万字符分片存入 account_parts。
 * 大文本走绑定参数（不占 SQL 语句 100KB 长度限制），单片 UTF-8 最大约 600KB，
 * 低于 D1 单行 2MB 限制。读取合并为一次 batch()；写入为「1 次版本读取 + 1 次 batch」。
 * 按 D1 规则一次 batch 无论多少条语句都只计 1 次查询（免费档单次调用上限 50 次），写入是原子事务。
 * PUT 携带 base_rev 做乐观锁：版本不一致返回 409，客户端拉取合并后重推，避免多设备静默覆盖。
 */
const PART_SIZE = 200000;
const MAX_BODY = 8 * 1024 * 1024;
const MAX_ACCOUNTS = 50;
const MAX_STMTS = 900; // 保守自限：官方单 batch 可容纳数千条语句（仍计 1 次查询），900 远低于该能力

const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), {
  status,
  headers: Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Robots-Tag': 'noindex, nofollow'
  }, extra)
});

let schemaPromise = null;
function ensureSchema(env) {
  if (!schemaPromise) {
    schemaPromise = env.DB.batch([
      env.DB.prepare('CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0, parts INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS account_parts (account_id TEXT NOT NULL, idx INTEGER NOT NULL, part TEXT NOT NULL, PRIMARY KEY (account_id, idx))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)'),
      // 视频工坊 KV 表：与驾驶舱各表互不冲突
      env.DB.prepare('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)')
    ]).catch(e => { schemaPromise = null; throw e; });
  }
  return schemaPromise;
}

const validData = d => !!(d && d.settings && Array.isArray(d.orders) && Array.isArray(d.spends) && Array.isArray(d.tasks));

async function handleGet(env) {
  // 3 条读取合并为 1 次 batch：按 D1 规则只计 1 次查询，且同一事务内快照一致
  const [accRes, partRes, revRes] = await env.DB.batch([
    env.DB.prepare('SELECT id, name, created_at, parts FROM accounts'),
    env.DB.prepare('SELECT account_id, idx, part FROM account_parts ORDER BY account_id, idx'),
    env.DB.prepare("SELECT v FROM meta WHERE k = 'rev'")
  ]);
  const accs = accRes.results;
  const parts = partRes.results;
  const revRow = revRes.results[0];
  const byId = {};
  for (const p of parts) (byId[p.account_id] = byId[p.account_id] || []).push(p.part);
  const accounts = {};
  for (const a of accs) {
    try {
      const data = JSON.parse((byId[a.id] || []).join(''));
      if (validData(data)) accounts[a.id] = { name: a.name, createdAt: a.created_at, data };
    } catch (e) { /* 损坏的数据跳过，不影响其他视频号 */ }
  }
  return json({ accounts, updated_at: revRow ? Number(revRow.v) : 0 });
}

async function handlePut(request, env) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ error: '数据过大' }, 413);
  let body;
  try { body = JSON.parse(raw); } catch (e) { return json({ error: 'JSON 格式错误' }, 400); }
  const entries = Object.entries((body && body.accounts) || {});
  if (!entries.length) return json({ error: '至少需要一个视频号' }, 400);
  if (entries.length > MAX_ACCOUNTS) return json({ error: '视频号数量超出限制' }, 400);
  // 乐观锁：客户端带上它上次见到的版本号 base_rev；与服务端不一致说明别的设备/标签页已更新 → 409 让客户端先合并
  const baseRev = Number(body.base_rev) || 0;
  const cur = await env.DB.prepare("SELECT v FROM meta WHERE k = 'rev'").first();
  const curRev = cur ? Number(cur.v) : 0;
  if (curRev && baseRev !== curRev) return json({ error: '数据已被其他设备更新', code: 'conflict', updated_at: curRev }, 409);
  const now = Date.now();
  const stmts = [env.DB.prepare('DELETE FROM account_parts'), env.DB.prepare('DELETE FROM accounts')];
  for (const [id, a] of entries) {
    if (!id || id.length > 64 || !a || !validData(a.data)) return json({ error: '数据结构不合法' }, 400);
    const text = JSON.stringify(a.data);
    const parts = [];
    for (let i = 0; i < text.length; i += PART_SIZE) parts.push(text.slice(i, i + PART_SIZE));
    if (!parts.length) parts.push('');
    stmts.push(env.DB.prepare('INSERT INTO accounts (id, name, created_at, parts, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id, String(a.name || '视频号').slice(0, 60), Number(a.createdAt) || 0, parts.length, now));
    parts.forEach((p, i) => stmts.push(env.DB.prepare('INSERT INTO account_parts (account_id, idx, part) VALUES (?, ?, ?)').bind(id, i, p)));
  }
  stmts.push(env.DB.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('rev', ?)").bind(String(now)));
  if (stmts.length > MAX_STMTS) return json({ error: '数据量超出单次写入限制' }, 413);
  await env.DB.batch(stmts);
  return json({ ok: true, updated_at: now });
}

/* ===== AI 脚本转发（AI 带货视频工坊 · 开发版） =====
 * 中转站接口不支持浏览器跨域（OPTIONS 403），由 Worker 原样转发 chat/completions。
 * 上游由请求体 upstream 字段或环境变量 AI_UPSTREAM 指定，两者均空则报错，无内置默认上游。
 * 只做透传，不存储任何数据；口令沿用 ACCESS_TOKEN，上游 Key 由前端 Authorization 头携带。
 */
const AI_PROXY_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-access-token',
  'Access-Control-Max-Age': '86400'
};
async function handleAiProxy(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: AI_PROXY_CORS });
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405, AI_PROXY_CORS);
  if (!env.ACCESS_TOKEN) return json({ error: '服务端未设置访问口令：请在 Dashboard 的 Worker 设置中添加 Secret 变量 ACCESS_TOKEN' }, 503, AI_PROXY_CORS);
  if ((request.headers.get('X-Access-Token') || '') !== env.ACCESS_TOKEN) return json({ error: '口令错误' }, 401, AI_PROXY_CORS);
  const raw = await request.text();
  if (raw.length > 1024 * 1024) return json({ error: '请求过大' }, 413, AI_PROXY_CORS);
  /* 上游两级可配：请求体 upstream 字段（仅 https，转发前剥离）> 环境变量 AI_UPSTREAM；均空则报错，不设内置默认上游 */
  let upstream = String(env.AI_UPSTREAM || '').trim();
  let body = raw;
  try {
    const j = JSON.parse(raw);
    if (j && typeof j.upstream === 'string' && j.upstream.trim()) {
      const u = j.upstream.trim();
      if (!/^https:\/\//.test(u)) return json({ error: '中转上游地址必须是 https 完整 URL（如 https://api.xxx.com/v1/chat/completions）' }, 400, AI_PROXY_CORS);
      upstream = u;
      delete j.upstream;
      body = JSON.stringify(j);
    }
  } catch (e) { /* 非 JSON body 原样转发，上游只能来自 AI_UPSTREAM */ }
  if (!upstream) return json({ error: '未配置上游地址：请在 AI 配置中填写「中转上游地址」（完整 https chat/completions URL），或在 Worker 设置中添加变量 AI_UPSTREAM' }, 400, AI_PROXY_CORS);
  try {
    const upstreamResp = await fetch(upstream, {
      method: 'POST',
      headers: {
        'Authorization': request.headers.get('Authorization') || '',
        'Content-Type': request.headers.get('Content-Type') || 'application/json'
      },
      body
    });
    const headers = new Headers(upstreamResp.headers);
    Object.entries(AI_PROXY_CORS).forEach(([k, v]) => headers.set(k, v));
    headers.set('Cache-Control', 'no-store');
    return new Response(upstreamResp.body, { status: upstreamResp.status, headers });
  } catch (e) {
    console.error('AI 代理转发失败:', e && e.message ? e.message : e);
    return new Response(JSON.stringify({ error: 'AI 上游请求失败，请稍后重试' }), {
      status: 502, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, AI_PROXY_CORS)
    });
  }
}

/* ===== AI 带货视频工坊 · 媒体转存（Cloudflare R2） =====
 * 生成接口返回的图片/视频 URL 有时效：前端生成成功后调本接口，由 Worker 服务端拉取源文件
 * 流式写入 R2（绑定 MEDIA），返回 r2.dev 永久 URL；D1 项目文档里只存永久 URL。
 * 也支持 dataUrl（本机上传的产品图 base64）直接落 R2，变为可参与生成的公网图。
 * 口令沿用 ACCESS_TOKEN；key 含随机段不可猜测；驾驶舱 /api/data 与 KV 接口不受影响。
 */
const MEDIA_CORS = {
  'Access-Control-Allow-Origin': '*',
  /* /api/media/download 为 GET（同源导出代理），非同源/本地调试的预检需要 GET 在允许方法内 */
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, x-access-token',
  'Access-Control-Max-Age': '86400'
};
const mediaJson = (obj, status = 200) => json(obj, status, MEDIA_CORS);
const MEDIA_MAX_BYTES = 150 * 1024 * 1024; // 单文件上限 150MB（45s 720p 视频远小于此）
const MEDIA_KINDS = ['image', 'video', 'character', 'product', 'storyboard', 'voice'];
const MEDIA_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac', 'audio/webm': 'weba' };

/* 按 URL 路径扩展名推断类型（content-type 缺失 / octet-stream 时兜底） */
function mediaTypeFromUrl(u, kind) {
  const m = String(u).split('?')[0].match(/\.(png|jpe?g|webp|gif|svg|mp4|mov|webm|mp3|wav|ogg|m4a|aac|flac)$/i);
  const ext = m ? m[1].toLowerCase() : '';
  const map = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac' };
  return map[ext] || (kind === 'voice' ? 'audio/mpeg' : kind === 'video' ? 'video/mp4' : 'image/png');
}

async function handleMediaTransfer(request, env) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) return mediaJson({ error: '请求过大（上限 8MB）' }, 413);
  let body;
  try { body = JSON.parse(raw); } catch (e) { return mediaJson({ error: 'JSON 格式错误' }, 400); }
  const base = String(env.R2_PUBLIC_BASE || '').replace(/\/+$/, '');
  if (!base) return mediaJson({ error: '服务端未配置 R2_PUBLIC_BASE：请检查 wrangler.toml 的 [vars]' }, 503);
  const projectId = String((body && body.projectId) || 'misc').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'misc';
  const kind = MEDIA_KINDS.includes(body && body.kind) ? body.kind : 'image';
  let contentType = '', src = '', payload = null;

  if (body && typeof body.dataUrl === 'string' && body.dataUrl.startsWith('data:')) {
    // 本机上传：data:image/jpeg;base64,... 解码后直传
    const m = body.dataUrl.match(/^data:([^;,]+);base64,([\s\S]+)$/);
    if (!m) return mediaJson({ error: 'dataUrl 格式不合法（须 base64 编码）' }, 400);
    contentType = m[1].toLowerCase();
    if (!/^(image|video|audio)\//.test(contentType)) return mediaJson({ error: '仅支持图片、视频或音频文件' }, 400);
    let bin;
    try { bin = atob(m[2]); } catch (e) { return mediaJson({ error: 'base64 解码失败' }, 400); }
    if (bin.length > MEDIA_MAX_BYTES) return mediaJson({ error: '文件超过 150MB 上限' }, 413);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    payload = arr;
    src = 'local-upload';
  } else if (body && typeof body.url === 'string' && /^https?:\/\//i.test(body.url)) {
    src = body.url;
    if (src.startsWith(base + '/')) return mediaJson({ ok: true, url: src, key: src.slice(base.length + 1), already: true, base }); // 已是 R2 地址，无需重复转存
    if (/\.m3u8(\?|$)/i.test(src)) return mediaJson({ error: 'HLS 流（m3u8）不支持转存，请使用 mp4 直链' }, 400);
    /* 鉴权源（可选）：部分厂商成片下载端点需 Bearer Key；仅接受 authorization 一个头，防任意头透传 */
    const fetchInit = { redirect: 'follow', signal: AbortSignal.timeout(120000) };
    const fh = body && body.fetchHeaders;
    if (fh && typeof fh === 'object' && typeof fh.authorization === 'string' && fh.authorization.trim()) {
      fetchInit.headers = { Authorization: fh.authorization.trim().slice(0, 500) };
    }
    let upstream;
    try { upstream = await fetch(src, fetchInit); }
    catch (e) { return mediaJson({ error: '源文件拉取失败（链接可能已过期）：' + (e && e.message ? e.message : e) }, 502); }
    if (!upstream.ok) return mediaJson({ error: '源文件拉取失败 HTTP ' + upstream.status + '（链接可能已过期或需要鉴权）' }, 502);
    contentType = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const len = Number(upstream.headers.get('content-length')) || 0;
    if (len > MEDIA_MAX_BYTES) return mediaJson({ error: '源文件超过 150MB 上限' }, 413);
    if (contentType && !/^(image|video|audio)\//.test(contentType) && contentType !== 'application/octet-stream') {
      return mediaJson({ error: '源地址返回的不是媒体文件（' + contentType + '），链接可能已过期' }, 502);
    }
    if (!contentType || contentType === 'application/octet-stream') contentType = mediaTypeFromUrl(src, kind);
    if (len > 0) {
      payload = upstream.body; // 上游带 Content-Length：已知长度，直接流式写入 R2（大文件不占内存）
    } else {
      // 上游分块传输无 Content-Length：R2 put 要求已知长度，先读入内存再传；设内存安全上限防 Worker 超限
      const BUF_MAX = 64 * 1024 * 1024;
      const reader = upstream.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MEDIA_MAX_BYTES || total > BUF_MAX) {
          try { await reader.cancel(); } catch (e) { /* 忽略取消异常 */ }
          return mediaJson({ error: total > MEDIA_MAX_BYTES ? '源文件超过 150MB 上限' : '源文件过大且上游未提供长度（分块传输），无法转存；请使用带 Content-Length 的直链' }, 413);
        }
        chunks.push(value);
      }
      const arr = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { arr.set(c, off); off += c.byteLength; }
      payload = arr;
    }
  } else {
    return mediaJson({ error: '请提供 url（http(s) 媒体直链）或 dataUrl（base64）' }, 400);
  }

  const ext = MEDIA_EXT[contentType] || (kind === 'voice' ? 'mp3' : kind === 'video' ? 'mp4' : 'png');
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const key = 'media/' + projectId + '/' + kind + '-' + Date.now().toString(36) + '-' + rand + '.' + ext;
  const obj = await env.MEDIA.put(key, payload, {
    httpMetadata: { contentType, cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { src: src.slice(0, 900), project: projectId }
  });
  return mediaJson({ ok: true, key, url: base + '/' + key, bytes: obj.size, contentType, base });
}

/* 物理删除 R2 媒体文件：重新生成替换旧版本 / 删除图片记录 / 删除项目时由前端调用。
 * 只接受本桶公共地址下 media/ 前缀的 key（本系统生成的文件），其余一律忽略，防误删。
 * 前端删除前已做跨项目引用检查（复制/导入的项目共享同一文件时不删）。R2 delete 幂等。 */
async function handleMediaDelete(request, env) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) return mediaJson({ error: '请求过大' }, 413);
  let body;
  try { body = JSON.parse(raw); } catch (e) { return mediaJson({ error: 'JSON 格式错误' }, 400); }
  const urls = body && Array.isArray(body.urls) ? body.urls : null;
  if (!urls || !urls.length) return mediaJson({ error: 'urls 不能为空' }, 400);
  if (urls.length > 200) return mediaJson({ error: '单次最多 200 条' }, 400);
  const base = String(env.R2_PUBLIC_BASE || '').replace(/\/+$/, '');
  if (!base) return mediaJson({ error: '服务端未配置 R2_PUBLIC_BASE：请检查 wrangler.toml 的 [vars]' }, 503);
  const keys = [];
  for (const u of urls) {
    const s = String(u || '');
    if (!s.startsWith(base + '/')) continue; // 非本桶地址：忽略
    const key = s.slice(base.length + 1);
    // 只删本系统生成的 media/<项目>/<文件> 结构；拒绝路径穿越与任意 key
    if (!/^media\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/.test(key) || key.includes('..')) continue;
    if (!keys.includes(key)) keys.push(key);
  }
  if (keys.length) await env.MEDIA.delete(keys);
  return mediaJson({ ok: true, deleted: keys.length, keys });
}

/* 同源媒体下载代理：R2 公共开发 URL 默认不带 CORS 头，浏览器第 9 步导出 fetch 视频直链会报 Failed to fetch。
 * 由 Worker 直接用 R2 绑定读取对象并返回附件响应，彻底绕开跨域；只接受本桶 media/ 前缀的 key，杜绝 SSRF。 */
async function handleMediaDownload(request, env) {
  const base = String(env.R2_PUBLIC_BASE || '').replace(/\/+$/, '');
  if (!base) return mediaJson({ error: '服务端未配置 R2_PUBLIC_BASE：请检查 wrangler.toml 的 [vars]' }, 503);
  const src = String(new URL(request.url).searchParams.get('url') || '');
  if (!src.startsWith(base + '/media/')) return mediaJson({ error: '仅支持下载本系统转存的媒体文件' }, 400);
  const key = src.slice(base.length + 1);
  if (!/^media\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/.test(key) || key.includes('..')) return mediaJson({ error: '媒体路径不合法' }, 400);
  const obj = await env.MEDIA.get(key);
  if (!obj) return mediaJson({ error: '文件不存在或已被清理' }, 404);
  const ct = (obj.httpMetadata && obj.httpMetadata.contentType) || mediaTypeFromUrl(src, 'video');
  const name = key.split('/').pop().replace(/[^A-Za-z0-9._-]/g, '_');
  /* 带上 MEDIA_CORS：同源导出用不到，但非同源/本地调试 fetch 需要响应也含 Allow-Origin，否则预检过了仍被拦 */
  const headers = new Headers(MEDIA_CORS);
  headers.set('Content-Type', ct);
  headers.set('Content-Disposition', 'attachment; filename="' + name + '"');
  headers.set('Content-Length', String(obj.size));
  headers.set('Cache-Control', 'private, max-age=3600');
  return new Response(obj.body, { headers });
}

/* R2 存储用量统计：绑定 list() 列举桶内全部对象并汇总大小，无需创建 Cloudflare API 密钥。
 * list 属 Class A 操作（免费 100 万次/月），每页 1000 条，个人桶通常几页；
 * 上限 100 页（10 万文件）防极端情况超时，超出时返回 truncated=true（用量为部分统计）。 */
const MEDIA_QUOTA_BYTES = 10 * 1024 * 1024 * 1024; // R2 Free 免费额度 10GB/月
async function handleMediaStats(env) {
  let bytes = 0, objects = 0, cursor, truncated = false;
  for (let page = 0; page < 100; page++) {
    const r = await env.MEDIA.list({ limit: 1000, cursor });
    (r.objects || []).forEach(o => { bytes += Number(o.size) || 0; objects++; });
    truncated = !!r.truncated;
    if (!truncated || !r.cursor) break;
    cursor = r.cursor;
  }
  return mediaJson({ ok: true, bytes, objects, quotaBytes: MEDIA_QUOTA_BYTES, truncated });
}

/* 孤儿文件清理：R2 中存在但 D1 任何记录都不再引用的文件（删除失败 / 转存成功后项目保存失败的残留）。
 * 服务端全量对比：R2 list(media/ 前缀) × kv 表全部记录文本；URL 出现在任何记录的任何字段（含 prevUrl / srcUrl）
 * 都算被引用——宁可漏删不可误删。安全口径：
 * ① 只对比 media/<项目>/<文件> 结构，其余 key 一律忽略；② 上传未满 24 小时的文件跳过（防误删刚生成还没落库的在途产物）；
 * ③ 执行删除时服务端重新扫描现状，不信任前端传入的清单（预览与执行之间新产生的引用不会被删）；
 * ④ dryRun=true 仅返回统计与样例，不做任何删除。 */
const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;
const ORPHAN_KEY_RE = /^media\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/;
async function handleMediaOrphans(request, env) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) return mediaJson({ error: '请求过大' }, 413);
  let body;
  try { body = JSON.parse(raw || '{}'); } catch (e) { return mediaJson({ error: 'JSON 格式错误' }, 400); }
  const dryRun = !!(body && body.dryRun);
  const base = String(env.R2_PUBLIC_BASE || '').replace(/\/+$/, '');
  if (!base) return mediaJson({ error: '服务端未配置 R2_PUBLIC_BASE：请检查 wrangler.toml 的 [vars]' }, 503);
  await ensureSchema(env);
  const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const urlRe = new RegExp(esc + '/(media/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+)', 'g');
  const ORPHAN_CAP_MSG = '云端记录已达单次扫描上限（5000 条），无法确认引用完整性，已拒绝清理以免误删在用文件';
  /* 引用集合必须完整：单次 SQL 上限 5000 条，一旦触顶说明可能还有未扫描的记录引用了桶内文件，
   * 此时无论预览还是执行都直接拒绝（宁可漏删不可误删），避免把在用的分镜图/视频当成孤儿删掉。
   * 抽成函数是为了「执行前再扫一次」：预览与执行之间新落库的引用不会被删（安全口径③）。 */
  const scanRefs = async () => {
    const res = await env.DB.prepare("SELECT value FROM kv WHERE key LIKE 'alien:%' LIMIT 5000").all();
    const rows = res.results || [];
    if (rows.length >= 5000) return null;
    const set = new Set();
    for (const row of rows) {
      const text = String(row.value || '');
      let m;
      urlRe.lastIndex = 0;
      while ((m = urlRe.exec(text))) set.add(m[1]);
    }
    return set;
  };
  // 1) D1 全部工坊记录 → 被引用 key 集合（全文扫描，任何字段引用都算）
  const referenced = await scanRefs();
  if (!referenced) return mediaJson({ error: ORPHAN_CAP_MSG }, 409);
  // 2) 桶内 media/ 全量列举 → 孤儿候选（分页上限与 stats 一致：100 页 × 1000 条）
  const now = Date.now();
  let cursor, truncated = false, totalObjects = 0, skippedRecent = 0;
  const orphans = [];
  for (let page = 0; page < 100; page++) {
    const r = await env.MEDIA.list({ limit: 1000, cursor, prefix: 'media/' });
    for (const o of (r.objects || [])) {
      totalObjects++;
      if (!ORPHAN_KEY_RE.test(o.key) || o.key.includes('..') || referenced.has(o.key)) continue;
      const uploaded = o.uploaded ? new Date(o.uploaded).getTime() : 0;
      if (uploaded && now - uploaded < ORPHAN_MIN_AGE_MS) { skippedRecent++; continue; }
      orphans.push({ key: o.key, bytes: Number(o.size) || 0 });
    }
    truncated = !!r.truncated;
    if (!truncated || !r.cursor) break;
    cursor = r.cursor;
  }
  const orphanBytes = orphans.reduce((s, o) => s + o.bytes, 0);
  if (dryRun) return mediaJson({ ok: true, dryRun: true, totalObjects, referenced: referenced.size, orphans: orphans.length, orphanBytes, skippedRecent, truncated, sample: orphans.slice(0, 20).map(o => o.key) });
  /* 执行前重新扫描现状：预览→执行之间任何新落库的引用都不删，也不信任前端传入的清单 */
  const fresh = await scanRefs();
  if (!fresh) return mediaJson({ error: ORPHAN_CAP_MSG }, 409);
  const targets = orphans.filter(o => !fresh.has(o.key));
  let deleted = 0;
  for (let i = 0; i < targets.length; i += 1000) {
    const keys = targets.slice(i, i + 1000).map(o => o.key);
    await env.MEDIA.delete(keys); // R2 单次 delete 上限 1000 key，幂等
    deleted += keys.length;
  }
  return mediaJson({ ok: true, deleted, freedBytes: targets.reduce((s, o) => s + o.bytes, 0), totalObjects, skippedRecent, truncated, skippedNewRefs: orphans.length - targets.length });
}

/* ===== AI 带货视频工坊 · 云端 KV 存储（同一 D1 库的独立 kv 表） =====
 * - key 形如 alien:project:<id> / alien:prefs / alien:index / alien:errlog / alien:test-status
 * - alien:cloud（前端连接配置 + 待补传队列）禁止上传，避免口令进库 / 多设备互相覆盖
 * - 单值 ≤1.5MB 字符（低于 D1 单行 2MB 限制）；批量写走 batch() 原子事务，只计 1 次查询
 * - 多设备冲突 v1 口径：同 key 最后写入胜出（last-write-wins）
 * - 页面入口 /video/list.html；设置页「云端存储」填本 Worker 网址与 ACCESS_TOKEN
 */
const KV_MAX_VALUE = 1500000; // 与前端 Core.save 的 1.5MB 项目上限一致
const KV_MAX_ITEMS = 200;     // 单次 bulk 条数上限（前端按 100 条分批）
const KV_KEY_RE = /^alien:[A-Za-z0-9:._-]{1,180}$/;

const KV_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, x-access-token, x-body-encoding',
  'Access-Control-Max-Age': '86400'
};
const kvJson = (obj, status = 200) => json(obj, status, KV_CORS);

const kvValidKey = k => typeof k === 'string' && k !== 'alien:cloud' && KV_KEY_RE.test(k);
const kvValidValue = v => typeof v === 'string' && v.length <= KV_MAX_VALUE;

/* 陈旧写回守卫：客户端带上它最后见到的 updatedAt，若云端已被其他标签页更新到更新版本则拒绝整批写入。
 * 注意：本守卫是「一次 SELECT + 一次写入」，并非同一事务内的原子比较（D1 batch 无法基于 SELECT 结果分支）；
 * 两个标签在同一毫秒并发写同一 key 时仍可能后写覆盖先写，这是 v1 last-write-wins 的已知边界，
 * 正常跨页编辑（间隔秒级）可可靠拦截。不要把它当作强一致锁使用。 */
async function kvGuardStale(env, key, expect) {
  if (expect == null || !kvValidKey(key)) return false;
  const row = await env.DB.prepare('SELECT value FROM kv WHERE key = ?').bind(key).first();
  if (!row) return false;
  let cur; try { cur = JSON.parse(row.value); } catch (e) { return false; }
  return !!(cur && Number(cur.updatedAt) > Number(expect));
}
const KV_STALE_MSG = '项目已在其他页面更新，请刷新本页后再操作，避免覆盖新数据';

/* 读取 KV 请求体原文：支持 X-Body-Encoding: gzip。
 * 浏览器 fetch keepalive 的请求体有约 64KB 配额，前端关页兜底会把超限的待写入 gzip 压缩后提交；
 * Workers 不保证自动解压请求体，这里显式解压，解压失败（如边缘已解压）则按原文继续，保证两种情况都可用。 */
async function kvBodyText(request) {
  const enc = String(request.headers.get('X-Body-Encoding') || request.headers.get('Content-Encoding') || '').toLowerCase();
  const buf = await request.arrayBuffer();
  if (enc.indexOf('gzip') >= 0 && typeof DecompressionStream !== 'undefined') {
    try { return await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text(); }
    catch (e) { /* 可能已被边缘解压：回退按原文解析 */ }
  }
  return typeof buf === 'string' ? buf : new TextDecoder('utf-8').decode(buf);
}

async function kvReadBody(request) {
  const raw = await kvBodyText(request);
  if (raw.length > MAX_BODY) { const e = new Error('请求过大'); e.status = 413; throw e; }
  try { return JSON.parse(raw); } catch (e) { const err = new Error('JSON 格式错误'); err.status = 400; throw err; }
}

/* GET 读响应条件缓存：ETag=数据版本（updated_at），Cache-Control:no-cache 强制浏览器每次带 If-None-Match 回源校验。
 * 数据未变 → 304 空体（浏览器用本地缓存体，省大报文传输）；已变 → 200 新体。D1 仍每次实时查询，实时语义不变。 */
function kvGetResponse(request, payload, etag) {
  const h = Object.assign({}, KV_CORS, { 'Cache-Control': 'no-cache', 'ETag': etag });
  if ((request.headers.get('If-None-Match') || '') === etag) return new Response(null, { status: 304, headers: h });
  return json(payload, 200, h);
}

/* GET /api/kv?key=alien:xxx — 单键实时查询（online-only 模式，每次读都查 D1）。
 * 可选 v=<updated_at>：客户端会话缓存版本号校验，与服务端当前版本一致即回 304 空体（省大报文，D1 仍实时查询）。 */
async function handleKvGet(request, url, env) {
  const key = url.searchParams.get('key') || '';
  if (!kvValidKey(key)) return kvJson({ error: 'key 不合法（须 alien: 前缀，且不能是 alien:cloud）' }, 400);
  const res = await env.DB.prepare('SELECT key, value, updated_at FROM kv WHERE key = ?').bind(key).first();
  const updatedAt = res ? res.updated_at : 0;
  const etag = '"' + updatedAt + '"';
  const vParam = url.searchParams.get('v');
  if (vParam != null && vParam === String(updatedAt)) {
    return new Response(null, { status: 304, headers: Object.assign({}, KV_CORS, { 'Cache-Control': 'no-cache', 'ETag': etag }) });
  }
  const payload = { key, value: res ? res.value : null, updated_at: updatedAt };
  return kvGetResponse(request, payload, etag);
}

/* GET /api/kv?keys=k1,k2,… — 批量读多键（首屏预热：一次往返取回项目+偏好，替代串行多次单键读）。
 * 缺失的键返回 value:null；单次最多 50 键；一条 IN 查询只计一次 D1 读取。 */
async function handleKvMultiGet(request, url, env) {
  const raw = url.searchParams.get('keys') || '';
  const keys = [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))];
  if (!keys.length || keys.length > 50) return kvJson({ error: 'keys 须为 1-50 个逗号分隔的键' }, 400);
  if (keys.some(k => !kvValidKey(k))) return kvJson({ error: 'key 不合法（须 alien: 前缀，且不能是 alien:cloud）' }, 400);
  const ph = keys.map(() => '?').join(',');
  const res = await env.DB.prepare('SELECT key, value, updated_at FROM kv WHERE key IN (' + ph + ')').bind(...keys).all();
  const found = new Map((res.results || []).map(r => [r.key, r]));
  const items = keys.map(k => { const r = found.get(k); return { key: k, value: r ? r.value : null, updated_at: r ? r.updated_at : 0 }; });
  return kvGetResponse(request, { items, count: items.length, time: Date.now() }, '"' + items.map(i => i.updated_at).join('.') + '"');
}

/* GET /api/kv?prefix=alien: — 全量拉取（启动引导 / 手动重拉） */
async function handleKvList(request, url, env) {
  const prefix = url.searchParams.get('prefix') || 'alien:';
  if (!prefix.startsWith('alien:')) return kvJson({ error: 'prefix 必须以 alien: 开头' }, 400);
  const like = prefix.replace(/[\\%_]/g, m => '\\' + m) + '%';
  const res = await env.DB.prepare("SELECT key, value, updated_at FROM kv WHERE key LIKE ? ESCAPE '\\' ORDER BY key LIMIT 5000").bind(like).all();
  /* 与孤儿清理同一门禁口径：LIMIT 5000 触顶说明全量结果不完整，显式标记 truncated，
   * 前端 NB.all() 会中止「清空云端 / 全量备份」这类依赖完整集合的操作，避免只删/只备份前 5000 条。 */
  const truncated = (res.results || []).length >= 5000;
  const items = (res.results || []).filter(r => r.key !== 'alien:cloud');
  return kvGetResponse(request, { items, count: items.length, truncated, time: Date.now() }, '"' + items.map(r => r.updated_at).join('.') + '"');
}

/* PUT /api/kv {key, value} — 单键写入 */
async function handleKvPut(request, env) {
  const body = await kvReadBody(request);
  if (!body || !kvValidKey(body.key)) return kvJson({ error: 'key 不合法（须 alien: 前缀，且不能是 alien:cloud）' }, 400);
  if (!kvValidValue(body.value)) return kvJson({ error: 'value 须为字符串且 ≤1.5MB' }, 400);
  if (await kvGuardStale(env, body.key, body.expectUpdatedAt)) return kvJson({ error: KV_STALE_MSG }, 409);
  const now = Date.now();
  await env.DB.prepare('INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?, ?, ?)').bind(body.key, body.value, now).run();
  return kvJson({ ok: true, key: body.key, updated_at: now });
}

/* POST /api/kv/bulk {items:[{key, value}]} — 批量写入；value 为 null 表示删除该键 */
async function handleKvBulk(request, env) {
  const body = await kvReadBody(request);
  const items = body && Array.isArray(body.items) ? body.items : null;
  if (!items || !items.length) return kvJson({ error: 'items 不能为空' }, 400);
  if (items.length > KV_MAX_ITEMS) return kvJson({ error: '单次最多 ' + KV_MAX_ITEMS + ' 条' }, 400);
  const g = body.guard;
  if (g && g.key && await kvGuardStale(env, g.key, g.expectUpdatedAt)) return kvJson({ error: KV_STALE_MSG }, 409);
  const now = Date.now();
  const stmts = [];
  for (const it of items) {
    if (!it || !kvValidKey(it.key)) return kvJson({ error: 'key 不合法：' + String(it && it.key).slice(0, 80) }, 400);
    if (it.value === null) { stmts.push(env.DB.prepare('DELETE FROM kv WHERE key = ?').bind(it.key)); continue; }
    if (!kvValidValue(it.value)) return kvJson({ error: 'value 须为字符串或 null（删除），且 ≤1.5MB：' + it.key }, 400);
    stmts.push(env.DB.prepare('INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?, ?, ?)').bind(it.key, it.value, now));
  }
  await env.DB.batch(stmts); // 原子事务：要么整批成功、要么整批不动
  return kvJson({ ok: true, count: items.length, updated_at: now });
}

/* DELETE /api/kv?key= — 单键删除 */
async function handleKvDelete(url, env) {
  const key = url.searchParams.get('key') || '';
  if (!kvValidKey(key)) return kvJson({ error: 'key 不合法' }, 400);
  await env.DB.prepare('DELETE FROM kv WHERE key = ?').bind(key).run();
  return kvJson({ ok: true, key });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (url.pathname === '/api/ai/chat') return handleAiProxy(request, env);
    // ===== 媒体转存路由（R2）：与 KV / 驾驶舱相互独立 =====
    if (url.pathname === '/api/media/transfer') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: MEDIA_CORS });
      if (!env.ACCESS_TOKEN) return mediaJson({ error: '服务端未设置访问口令：请在 Dashboard 的 Worker 设置中添加 Secret 变量 ACCESS_TOKEN' }, 503);
      if ((request.headers.get('X-Access-Token') || '') !== env.ACCESS_TOKEN) return mediaJson({ error: '口令错误' }, 401);
      if (request.method !== 'POST') return mediaJson({ error: 'method not allowed' }, 405);
      if (!env.MEDIA) return mediaJson({ error: '未绑定 R2：请检查 wrangler.toml 的 [[r2_buckets]]（binding = "MEDIA"）并重新部署' }, 503);
      try { return await handleMediaTransfer(request, env); }
      catch (e) {
        console.error('媒体转存失败:', e && e.stack ? e.stack : e);
        return mediaJson({ error: '转存失败：' + (e && e.message ? String(e.message).slice(0, 160) : '服务异常，请稍后重试') }, 500);
      }
    }
    if (url.pathname === '/api/media/download') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: MEDIA_CORS });
      if (!env.ACCESS_TOKEN) return mediaJson({ error: '服务端未设置访问口令：请在 Dashboard 的 Worker 设置中添加 Secret 变量 ACCESS_TOKEN' }, 503);
      if ((request.headers.get('X-Access-Token') || '') !== env.ACCESS_TOKEN) return mediaJson({ error: '口令错误' }, 401);
      if (request.method !== 'GET') return mediaJson({ error: 'method not allowed' }, 405);
      if (!env.MEDIA) return mediaJson({ error: '未绑定 R2：请检查 wrangler.toml 的 [[r2_buckets]]（binding = "MEDIA"）并重新部署' }, 503);
      try { return await handleMediaDownload(request, env); }
      catch (e) {
        console.error('媒体下载失败:', e && e.stack ? e.stack : e);
        return mediaJson({ error: '下载失败：' + (e && e.message ? String(e.message).slice(0, 160) : '服务异常，请稍后重试') }, 500);
      }
    }
    if (url.pathname === '/api/media/delete') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: MEDIA_CORS });
      if (!env.ACCESS_TOKEN) return mediaJson({ error: '服务端未设置访问口令：请在 Dashboard 的 Worker 设置中添加 Secret 变量 ACCESS_TOKEN' }, 503);
      if ((request.headers.get('X-Access-Token') || '') !== env.ACCESS_TOKEN) return mediaJson({ error: '口令错误' }, 401);
      if (request.method !== 'POST') return mediaJson({ error: 'method not allowed' }, 405);
      if (!env.MEDIA) return mediaJson({ error: '未绑定 R2：请检查 wrangler.toml 的 [[r2_buckets]]（binding = "MEDIA"）并重新部署' }, 503);
      try { return await handleMediaDelete(request, env); }
      catch (e) {
        console.error('媒体删除失败:', e && e.stack ? e.stack : e);
        return mediaJson({ error: '删除失败：' + (e && e.message ? String(e.message).slice(0, 160) : '服务异常，请稍后重试') }, 500);
      }
    }
    if (url.pathname === '/api/media/stats') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: MEDIA_CORS });
      if (!env.ACCESS_TOKEN) return mediaJson({ error: '服务端未设置访问口令：请在 Dashboard 的 Worker 设置中添加 Secret 变量 ACCESS_TOKEN' }, 503);
      if ((request.headers.get('X-Access-Token') || '') !== env.ACCESS_TOKEN) return mediaJson({ error: '口令错误' }, 401);
      if (request.method !== 'GET') return mediaJson({ error: 'method not allowed' }, 405);
      if (!env.MEDIA) return mediaJson({ error: '未绑定 R2：请检查 wrangler.toml 的 [[r2_buckets]]（binding = "MEDIA"）并重新部署' }, 503);
      try { return await handleMediaStats(env); }
      catch (e) {
        console.error('媒体用量统计失败:', e && e.stack ? e.stack : e);
        return mediaJson({ error: '统计失败：' + (e && e.message ? String(e.message).slice(0, 160) : '服务异常，请稍后重试') }, 500);
      }
    }
    if (url.pathname === '/api/media/orphans') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: MEDIA_CORS });
      if (!env.ACCESS_TOKEN) return mediaJson({ error: '服务端未设置访问口令：请在 Dashboard 的 Worker 设置中添加 Secret 变量 ACCESS_TOKEN' }, 503);
      if ((request.headers.get('X-Access-Token') || '') !== env.ACCESS_TOKEN) return mediaJson({ error: '口令错误' }, 401);
      if (request.method !== 'POST') return mediaJson({ error: 'method not allowed' }, 405);
      if (!env.MEDIA) return mediaJson({ error: '未绑定 R2：请检查 wrangler.toml 的 [[r2_buckets]]（binding = "MEDIA"）并重新部署' }, 503);
      if (!env.DB) return mediaJson({ error: '未绑定 D1 数据库：请检查 wrangler.toml 的 [[d1_databases]] 配置' }, 503);
      try { return await handleMediaOrphans(request, env); }
      catch (e) {
        console.error('孤儿文件清理失败:', e && e.stack ? e.stack : e);
        return mediaJson({ error: '清理失败：' + (e && e.message ? String(e.message).slice(0, 160) : '服务异常，请稍后重试') }, 500);
      }
    }
    // ===== 视频工坊 KV 路由（与驾驶舱 /api/data 相互独立，互不影响） =====
    if (url.pathname === '/api/health' || url.pathname === '/api/kv' || url.pathname === '/api/kv/bulk') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: KV_CORS });
      if (!env.ACCESS_TOKEN) return kvJson({ error: '服务端未设置访问口令：请在 Dashboard 的 Worker 设置中添加 Secret 变量 ACCESS_TOKEN' }, 503);
      if (!env.DB) return kvJson({ error: '未绑定 D1 数据库：请检查 wrangler.toml 的 [[d1_databases]] 配置' }, 503);
      if ((request.headers.get('X-Access-Token') || '') !== env.ACCESS_TOKEN) return kvJson({ error: '口令错误' }, 401);
      try {
        await ensureSchema(env);
        if (url.pathname === '/api/health') return kvJson({ ok: true, service: 'video-studio-d1', time: Date.now(), media: !!env.MEDIA, gzip: true, mediaBase: String(env.R2_PUBLIC_BASE || '') });
        if (url.pathname === '/api/kv') {
          if (request.method === 'GET') {
            if (url.searchParams.has('keys')) return await handleKvMultiGet(request, url, env);
            return url.searchParams.has('key') ? await handleKvGet(request, url, env) : await handleKvList(request, url, env);
          }
          if (request.method === 'PUT') return await handleKvPut(request, env);
          if (request.method === 'DELETE') return await handleKvDelete(url, env);
          return kvJson({ error: 'method not allowed' }, 405);
        }
        if (request.method === 'POST') return await handleKvBulk(request, env);
        return kvJson({ error: 'method not allowed' }, 405);
      } catch (e) {
        if (e && e.status) return kvJson({ error: e.message }, e.status);
        console.error('KV API 处理失败:', e && e.stack ? e.stack : e);
        return kvJson({ error: '服务异常，请稍后重试' }, 500);
      }
    }
    if (url.pathname !== '/api/data') return json({ error: 'not found' }, 404);
    if (!env.ACCESS_TOKEN) return json({ error: '服务端未设置访问口令：请在 Dashboard 的 Worker 设置中添加 Secret 变量 ACCESS_TOKEN' }, 503);
    if (!env.DB) return json({ error: '未绑定 D1 数据库：请检查 wrangler.toml 的 [[d1_databases]] 配置' }, 503);
    const token = request.headers.get('X-Access-Token') || '';
    if (token !== env.ACCESS_TOKEN) return json({ error: '口令错误' }, 401);
    try {
      await ensureSchema(env);
      if (request.method === 'GET') return await handleGet(env);
      if (request.method === 'PUT') return await handlePut(request, env);
      return json({ error: 'method not allowed' }, 405);
    } catch (e) {
      // 详情只进 Workers Logs（Dashboard → Worker → Logs），不回传前端，避免泄露 SQL/表结构
      console.error('API 处理失败:', e && e.stack ? e.stack : e);
      return json({ error: '服务异常，请稍后重试' }, 500);
    }
  }
};
