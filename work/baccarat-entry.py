"""Keep original LAN bookmarks usable without running a second game engine."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit


class Entry(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        path = url.path if url.path.startswith('/B') else '/'
        target = 'http://192.168.88.176:8777' + path
        if url.query:
            target += '?' + url.query
        self.send_response(302)
        self.send_header('Location', target)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', '0')
        self.end_headers()

    do_HEAD = do_GET


if __name__ == '__main__':
    ThreadingHTTPServer(('192.168.88.176', 8773), Entry).serve_forever()
