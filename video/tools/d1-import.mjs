/**
 * d1-import.mjs — 把导出的 JSON 备份直接初始化进 Cloudflare D1（备用通道）
 * 主通道是应用内「设置 → 数据与诊断 → 启用并上传本机数据」；本脚本适合已有导出文件的场景。
 *
 * 用法（Node 18+，无第三方依赖）：
 *   node tools/d1-import.mjs --file <json> --worker <https://xxx.workers.dev> --token <ACCESS_TOKEN> [--dry-run]
 *
 * 支持三种输入：
 *   1) KV 全量备份：{ manifest:{format:'video-kv-dump'}, items:[{key,value}] }（设置页「导出全量备份 (KV)」）
 *   2) 全部项目包：{ manifest:{format:'video-all-projects'}, projects:[...] }（旧版「导出全部项目包」，设置页「导入备份」同样支持）
 *   3) 单项目包：  { manifest:{format:'video-project-package'|'alien-project-package'}, project:{...} }
 *   4) 裸数组：    [{key,value}, ...]
 *
 * 写入规则：POST /api/kv/bulk，100 条/批；同 key 覆盖（last-write-wins）；
 *          alien:cloud 连接配置永不上传；项目索引 alien:index 不上传（应用启动会自动重建）。
 */
import { readFileSync } from 'node:fs';

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const file = arg('file', '');
const worker = String(arg('worker', '')).replace(/\/+$/, '');
const token = arg('token', '');
const dryRun = process.argv.includes('--dry-run');

function fail(msg) { console.error('✗ ' + msg); process.exit(1); }
if (!file || !worker || !token) fail('用法: node d1-import.mjs --file <json> --worker <url> --token <口令> [--dry-run]');

let raw;
try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { fail('读取/解析文件失败: ' + e.message); }

/* 归一化为 [{key, value}] */
let items = [];
const fmt = raw && raw.manifest && raw.manifest.format;
if (Array.isArray(raw)) items = raw;
else if (fmt === 'video-kv-dump' && Array.isArray(raw.items)) items = raw.items;
else if (fmt === 'video-all-projects' && Array.isArray(raw.projects)) items = raw.projects.map(p => ({ key: 'alien:project:' + p.id, value: JSON.stringify(p) }));
else if ((fmt === 'video-project-package' || fmt === 'alien-project-package') && raw.project) items = [{ key: 'alien:project:' + raw.project.id, value: JSON.stringify(raw.project) }];
else fail('无法识别的文件格式（支持 video-kv-dump / video-all-projects / video-project-package / 裸 [{key,value}] 数组）');

items = items.filter(it => it && typeof it.key === 'string' && it.key.startsWith('alien:') && it.key !== 'alien:cloud' && it.key !== 'alien:index' && typeof it.value === 'string');
if (!items.length) fail('文件中没有可导入的数据');
const oversize = items.filter(it => it.value.length > 1500000);
if (oversize.length) fail('以下 key 超过 1.5MB 上限: ' + oversize.map(it => it.key).join(', '));

console.log('待导入 ' + items.length + ' 条 → ' + worker + (dryRun ? '（dry-run 预览，不写入）' : ''));
items.forEach(it => console.log('  ' + it.key + '  (' + Math.round(it.value.length / 1024) + ' KB)'));
if (dryRun) { console.log('✓ 预览结束'); process.exit(0); }

async function post(path, body) {
  const res = await fetch(worker + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Access-Token': token },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch (e) { data = null; }
  if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
  return data;
}

(async () => {
  const health = await fetch(worker + '/api/health', { headers: { 'X-Access-Token': token } });
  if (!health.ok) { const t = await health.text(); let m = 'HTTP ' + health.status; try { m = JSON.parse(t).error || m; } catch (e) {} fail('连接测试失败: ' + m); }
  console.log('✓ 连接成功');
  let done = 0;
  for (let i = 0; i < items.length; i += 100) {
    const batch = items.slice(i, i + 100);
    await post('/api/kv/bulk', { items: batch });
    done += batch.length;
    console.log('✓ 已写入 ' + done + '/' + items.length);
  }
  console.log('✅ 导入完成。打开应用 → 设置 → 数据与诊断 → 填同样地址口令 → 「连接已有云端数据」即可使用。');
})().catch(e => fail(e.message));
