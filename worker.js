/**
 * 电商数据驾驶舱 · Cloudflare Workers 入口
 * - 静态资源（index.html 等）由 ASSETS 绑定提供
 * - /api/data 提供云端存储（D1），请求头 X-Access-Token 校验访问口令
 *
 * 必需环境：
 *   DB           — D1 数据库绑定（wrangler.toml [[d1_databases]] binding = "DB"）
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

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Robots-Tag': 'noindex, nofollow'
  }
});

let schemaPromise = null;
function ensureSchema(env) {
  if (!schemaPromise) {
    schemaPromise = env.DB.batch([
      env.DB.prepare('CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0, parts INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS account_parts (account_id TEXT NOT NULL, idx INTEGER NOT NULL, part TEXT NOT NULL, PRIMARY KEY (account_id, idx))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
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
