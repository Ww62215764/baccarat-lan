import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.request import build_opener, HTTPCookieProcessor

assets = Path(__file__).with_name('baccarat-lan')
client = build_opener(HTTPCookieProcessor(CookieJar()))
lock = threading.Lock()
routes = {'/': ('lobby.html', 'text/html; charset=utf-8'), '/roads.js': ('roads.js', 'text/javascript'), '/dealer-606.jpg': ('dealer-606.jpg', 'image/jpeg')}

class Lobby(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/status':
            try:
                with lock, client.open('http://192.168.88.176:8770/api/state', timeout=3) as response:
                    state = json.load(response)['state']
                data = json.dumps({k: state[k] for k in ('history','remaining','phase')}).encode()
                mime = 'application/json'
            except OSError:
                return self.send_error(503)
        elif self.path in routes:
            name, mime = routes[self.path]
            data = (assets / name).read_bytes()
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

if __name__ == '__main__':
    ThreadingHTTPServer(('192.168.88.176',8771), Lobby).serve_forever()
