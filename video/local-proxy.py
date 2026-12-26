"""
本地调试代理 — 模拟 Worker 的 /api/ai/chat 转发（口径与 worker.js / local-proxy.js 一致）
用法：AI_UPSTREAM=https://<供应商>/v1/chat/completions python local-proxy.py
     或启动时不设 AI_UPSTREAM，改在 AI 配置里填「中转上游地址」（请求体 upstream 字段，优先级更高）
然后设置页「中转上游地址」/ Worker 地址按本机调试需要填写。
无内置默认上游：两级都为空时明确报错，不会把请求偷偷发到任何第三方域名。
"""
import http.server
import json
import urllib.request
import urllib.error
import os

PORT = 8787
UPSTREAM = os.environ.get('AI_UPSTREAM', '').strip()
ACCESS_TOKEN = os.environ.get('ACCESS_TOKEN', 'local-dev')

CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type, x-access-token',
    'Access-Control-Max-Age': '86400'
}

class ProxyHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self._json_response(200, {
            'status': 'running',
            'proxy': 'local-dev',
            'upstream': UPSTREAM,
            'endpoint': '/api/ai/chat',
            'token': ACCESS_TOKEN
        })

    def do_OPTIONS(self):
        self.send_response(204)
        for k, v in CORS_HEADERS.items():
            self.send_header(k, v)
        self.end_headers()

    def do_POST(self):
        if self.path != '/api/ai/chat':
            self._json_response(404, {'error': 'not found'})
            return

        token = self.headers.get('X-Access-Token', '')
        if token != ACCESS_TOKEN:
            self._json_response(401, {'error': f'口令错误，当前本地口令: {ACCESS_TOKEN}'})
            return

        length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(length)

        # 上游两级可配（与 Worker 一致）：请求体 upstream 字段 > AI_UPSTREAM 环境变量；均空则报错，不设内置默认上游
        upstream = UPSTREAM
        try:
            j = json.loads(body)
            u = str(j.get('upstream') or '').strip()
            if u:
                if not u.startswith('https://'):
                    self._json_response(400, {'error': '中转上游地址必须是 https 完整 URL（如 https://api.xxx.com/v1/chat/completions）'})
                    return
                upstream = u
                j.pop('upstream', None)
                body = json.dumps(j).encode()
        except (ValueError, AttributeError):
            pass  # 非 JSON body 原样转发，上游只能来自 AI_UPSTREAM
        if not upstream:
            self._json_response(400, {'error': '未配置上游地址：请在 AI 配置中填写「中转上游地址」，或启动本地代理前设置环境变量 AI_UPSTREAM'})
            return

        # 调试日志
        print(f'\n  [REQ] Authorization: {self.headers.get("Authorization", "")[:20]}...')
        print(f'  [REQ] Body: {body.decode()[:200]}')

        req = urllib.request.Request(
            upstream,
            data=body,
            method='POST',
            headers={
                'Authorization': self.headers.get('Authorization', ''),
                'Content-Type': 'application/json',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
                'Accept': '*/*',
                'Accept-Encoding': 'gzip, deflate, br',
                'Connection': 'keep-alive',
                'sec-ch-ua': '"Google Chrome";v="155", "Chromium";v="155", "Not(A:Brand";v="24"',
                'sec-ch-ua-mobile': '?0',
                'sec-ch-ua-platform': '"Windows"'
            }
        )

        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = resp.read()
                print(f'  [RES] Status: {resp.status}, Body: {data.decode()[:200]}')
                self.send_response(resp.status)
                self.send_header('Content-Type', resp.headers.get('Content-Type', 'application/json'))
                for k, v in CORS_HEADERS.items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(data)
        except urllib.error.HTTPError as e:
            data = e.read()
            print(f'  [ERR] Status: {e.code}, Body: {data.decode()[:200]}')
            self.send_response(e.code)
            self.send_header('Content-Type', 'application/json')
            for k, v in CORS_HEADERS.items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)
        except Exception as e:
            self._json_response(502, {'error': f'上游请求失败: {str(e)}'})

    def _json_response(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        for k, v in CORS_HEADERS.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format, *args):
        print(f'  [{self.log_date_time_string()}] {format % args}')

if __name__ == '__main__':
    server = http.server.HTTPServer(('0.0.0.0', PORT), ProxyHandler)
    print(f'\n  [OK] local proxy started: http://localhost:{PORT}')
    print(f'  [SET] Worker address: http://localhost:{PORT}')
    print(f'  [KEY] X-Access-Token: {ACCESS_TOKEN}')
    print(f'  [TARGET] {UPSTREAM or "（未配置——请在 AI 配置填「中转上游地址」，或设置环境变量 AI_UPSTREAM）"}')
    print(f'  [STOP] Press Ctrl+C to stop\n')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n  Stopped')
        server.server_close()
