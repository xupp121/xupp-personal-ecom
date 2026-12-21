/**
 * 本地调试代理 — 模拟 Worker 的 /api/ai/chat 转发
 * 用法：node local-proxy.js
 * 然后设置页 Worker 地址填 http://localhost:8787
 */
const http = require('http');
const https = require('https');

const PORT = 8787;
// 默认上游：仅环境变量 AI_UPSTREAM 可指定；未设置则为空，需请求体 upstream 字段提供，否则报错
const UPSTREAM = (process.env.AI_UPSTREAM || '').trim();
const ACCESS_TOKEN = process.env.ACCESS_TOKEN || 'local-dev';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-access-token',
  'Access-Control-Max-Age': '86400'
};

const server = http.createServer((req, res) => {
  // CORS 预检
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    return res.end();
  }

  // 只处理 /api/ai/chat
  if (req.url !== '/api/ai/chat' || req.method !== 'POST') {
    res.writeHead(404, { 'Content-Type': 'application/json', ...CORS });
    return res.end(JSON.stringify({ error: 'not found' }));
  }

  // 校验口令
  const token = req.headers['x-access-token'] || '';
  if (token !== ACCESS_TOKEN) {
    res.writeHead(401, { 'Content-Type': 'application/json', ...CORS });
    return res.end(JSON.stringify({ error: '口令错误，当前本地口令: ' + ACCESS_TOKEN }));
  }

  // 收集请求体
  let body = '';
  req.on('data', chunk => body += chunk);
  req.on('end', () => {
    // 上游两级可配（与 Worker 一致）：请求体 upstream 字段（仅 https，转发前剥离）> AI_UPSTREAM 环境变量；均空则报错
    let upstream = UPSTREAM;
    let outBody = body;
    try {
      const j = JSON.parse(body);
      if (j && typeof j.upstream === 'string' && j.upstream.trim()) {
        const u = j.upstream.trim();
        if (!/^https:\/\//.test(u)) {
          res.writeHead(400, { 'Content-Type': 'application/json', ...CORS });
          return res.end(JSON.stringify({ error: '中转上游地址必须是 https 完整 URL（如 https://api.xxx.com/v1/chat/completions）' }));
        }
        upstream = u;
        delete j.upstream;
        outBody = JSON.stringify(j);
      }
    } catch (e) { /* 非 JSON body 原样转发，上游只能来自 AI_UPSTREAM */ }
    if (!upstream) {
      res.writeHead(400, { 'Content-Type': 'application/json', ...CORS });
      return res.end(JSON.stringify({ error: '未配置上游地址：请在 AI 配置中填写「中转上游地址」（完整 https chat/completions URL），或启动本地代理前设置环境变量 AI_UPSTREAM' }));
    }
    const upstreamUrl = new URL(upstream);
    const options = {
      hostname: upstreamUrl.hostname,
      path: upstreamUrl.pathname + upstreamUrl.search,
      method: 'POST',
      headers: {
        'Authorization': req.headers['authorization'] || '',
        'Content-Type': 'application/json'
      }
    };

    const proxyReq = https.request(options, proxyRes => {
      res.writeHead(proxyRes.statusCode, {
        'Content-Type': proxyRes.headers['content-type'] || 'application/json',
        ...CORS
      });
      proxyRes.pipe(res);
    });

    proxyReq.on('error', e => {
      res.writeHead(502, { 'Content-Type': 'application/json', ...CORS });
      res.end(JSON.stringify({ error: '上游请求失败: ' + e.message }));
    });

    proxyReq.write(outBody);
    proxyReq.end();
  });
});

server.listen(PORT, () => {
  console.log(`\n  ✅ 本地代理已启动: http://localhost:${PORT}`);
  console.log(`  📋 设置页 Worker 地址填: http://localhost:${PORT}`);
  console.log(`  🔑 X-Access-Token 填: ${ACCESS_TOKEN}`);
  console.log(`  🎯 默认转发目标: ${UPSTREAM || '（未配置——请在 AI 配置填「中转上游地址」，或设置环境变量 AI_UPSTREAM）'}\n`);
});
