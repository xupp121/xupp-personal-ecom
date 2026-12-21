/**
 * 本地调试代理 — 模拟 Worker 的 /api/ai/chat 转发
 * 用法：node local-proxy.js
 * 然后设置页 Worker 地址填 http://localhost:8787
 */
const http = require('http');
const https = require('https');

const PORT = 8787;
const UPSTREAM = 'https://api.790053500.com/v1/chat/completions';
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
    const upstreamUrl = new URL(UPSTREAM);
    const options = {
      hostname: upstreamUrl.hostname,
      path: upstreamUrl.pathname,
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

    proxyReq.write(body);
    proxyReq.end();
  });
});

server.listen(PORT, () => {
  console.log(`\n  ✅ 本地代理已启动: http://localhost:${PORT}`);
  console.log(`  📋 设置页 Worker 地址填: http://localhost:${PORT}`);
  console.log(`  🔑 X-Access-Token 填: ${ACCESS_TOKEN}`);
  console.log(`  🎯 转发目标: ${UPSTREAM}\n`);
});
