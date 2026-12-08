from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from sys import argv
from urllib.parse import urlsplit


PAGE = Path(__file__).resolve().parent / 'sites' / 'mobile-squeeze' / 'dist' / 'index.html'


class SqueezePage(BaseHTTPRequestHandler):
    def do_GET(self):
        self.serve_page(include_body=True)

    def do_HEAD(self):
        self.serve_page(include_body=False)

    def serve_page(self, include_body):
        if urlsplit(self.path).path not in ('/', '/index.html'):
            self.send_error(404)
            return
        try:
            page = PAGE.read_bytes()
        except OSError:
            self.send_error(503)
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(page)))
        self.end_headers()
        if include_body:
            self.wfile.write(page)

    def log_message(self, format, *args):
        pass


if __name__ == '__main__':
    address, port = argv[1:]
    with ThreadingHTTPServer((address, int(port)), SqueezePage) as server:
        print(f'Serving {PAGE.name} at http://{address}:{port}/', flush=True)
        server.serve_forever()
