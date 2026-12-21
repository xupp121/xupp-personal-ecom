"""
本地调试代理 — 模拟 Worker 的 /api/ai/chat 转发
用法：python local-proxy.py
然后设置页 Worker 地址填 http://localhost:8787
"""
import http.server
import json
import urllib.request
import os

PORT = 8787
UPSTREAM = 'https://api.790053500.com/v1/chat/completions'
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

        # 调试日志
        print(f'\n  [REQ] Authorization: {self.headers.get("Authorization", "")[:20]}...')
        print(f'  [REQ] Body: {body.decode()[:200]}')

        req = urllib.request.Request(
            UPSTREAM,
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
    print(f'  [TARGET] {UPSTREAM}')
    print(f'  [STOP] Press Ctrl+C to stop\n')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n  Stopped')
        server.server_close()
