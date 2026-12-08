"""Keep confirmed turns on the already-running, in-memory LAN shoe during rollout."""
import json
import re
import secrets
import threading
import time
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from runpy import run_path
from sys import argv


def still_playing(server, token, hand):
    conn = HTTPConnection(server.server_address[0], server.table_port, timeout=2)
    try:
        conn.request('GET', '/api/state', headers={'Cookie': 'table_shoe_player=' + token})
        response = conn.getresponse()
        if response.status != 200 or response.getheader('Set-Cookie'):
            return False
        state = json.loads(response.read())['state']
        return (not state.get('holdsSqueeze') and state['round'] == hand and not state['outcome']
                and (state['confirmed'].get('P') or state['confirmed'].get('B')))
    finally:
        conn.close()


def reserve(server, key):
    with server.lock:
        if key in server.seats:
            return
        server.seats.add(key)

    def hold_turn():
        try:
            until = time.monotonic() + 200
            while time.monotonic() < until:
                time.sleep(2.5)
                try:
                    if not still_playing(server, *key):
                        break
                except (OSError, ValueError):
                    continue
        finally:
            with server.lock:
                server.seats.discard(key)

    threading.Thread(target=hold_turn, daemon=True).start()


class SeatHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        server = self.server
        if self.headers.get('Origin') != server.origin:
            self.send_error(403)
            return
        seat = SimpleCookie(self.headers.get('Cookie', '')).get('table_shoe_player')
        path = re.fullmatch(r'/reserve/([0-9]{1,12})', self.path)
        if not path or not seat or not re.fullmatch(r'[A-Za-z0-9_-]{30}', seat.value):
            self.send_error(400)
            return
        key = (seat.value, int(path[1]))
        try:
            valid = still_playing(server, *key)
        except (OSError, ValueError):
            valid = False
        if valid:
            reserve(server, key)
        self.send_response(204 if valid else 409)
        self.send_header('Access-Control-Allow-Origin', server.origin)
        self.send_header('Access-Control-Allow-Credentials', 'true')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()

    def log_message(self, *_):
        pass


TableHandler = run_path(str(Path(__file__).with_name('baccarat-lan.py')))['Handler']


class LiveTableHandler(TableHandler):
    """Serve the current shoe and reserve its upstream seat before returning the receipt."""
    def api(self, path, body):
        server = self.server
        cookies = SimpleCookie(self.headers.get('Cookie', ''))
        seat = cookies.get('table_shoe_player')
        browser_token = seat.value if seat else None
        with server.lock:
            token = server.tickets.get(self.headers.get('X-Table-Seat')) or browser_token
        headers = {'Content-Type': 'application/json'}
        if token:
            cookies['table_shoe_player'] = token
        # Both game cookies can be needed when moving an existing balance from the old entry.
        headers['Cookie'] = '; '.join(cookies[name].OutputString(attrs=[]) for name in ('table_player','table_shoe_player') if name in cookies)
        conn = HTTPConnection(server.server_address[0], server.table_port, timeout=3)
        try:
            reading = path == '/api/state'
            conn.request('GET' if reading else 'POST', path, None if reading else json.dumps(body), headers)
            upstream = conn.getresponse()
            status = upstream.status
            issued = SimpleCookie(upstream.getheader('Set-Cookie') or '').get('table_shoe_player')
            data = json.loads(upstream.read())
            state = data['state']
            if issued:
                token = issued.value
            if not token:
                self.send_error(503)
                return
            if not state.get('holdsSqueeze') and not state['outcome'] and (state['confirmed'].get('P') or state['confirmed'].get('B')):
                reserve(server, (token, state['round']))
            state['holdsSqueeze'] = True
            # A tab can recover its own upstream seat if the mobile browser loses the cookie.
            with server.lock:
                if token not in server.by_player:
                    ticket = secrets.token_urlsafe(32)
                    server.by_player[token] = ticket
                    server.tickets[ticket] = token
                data['seatTicket'] = server.by_player[token]
        except (OSError, ValueError, KeyError):
            self.send_error(503)
            return
        finally:
            conn.close()
        self.reply(status, json.dumps(data).encode(), 'application/json', token if browser_token != token else None)


def seat_server(host, port, table_port, handler):
    server = ThreadingHTTPServer((host, int(port)), handler)
    server.table_port = int(table_port)
    server.origin = f'http://{host}:{table_port}'
    server.seats = set()
    server.lock = threading.Lock()
    server.cookie_name = 'table_shoe_player'
    server.tickets = {}
    server.by_player = {}
    return server


if __name__ == '__main__':
    host, port, table_port, *mode = argv[1:]
    with seat_server(host, port, table_port, LiveTableHandler if mode == ['--table'] else SeatHandler) as server:
        server.serve_forever()
