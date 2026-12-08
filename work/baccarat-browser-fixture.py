from http.server import ThreadingHTTPServer
from http.cookies import SimpleCookie
from pathlib import Path
from runpy import run_path
from sys import argv
from threading import Thread

mock = run_path(str(Path(__file__).with_name('baccarat-lan.py')))
mock['PHASE_SECONDS'].update(betting=9, result=10)

class FixtureTable(mock['Table']):
    def change(self, phase, now):
        super().change(phase, now)
        if self.shoe_number == self.round == 1 and phase == 'betting':
            self.shoe = ['K♥'] * 12 + [mock['CUT_CARD']] + ['K♥'] * 2 + list(reversed(['A♦','2♣','2♦','3♣','4♦','6♥']))
            self.history = [mock['score'](hand) for hand in (
                {'P':['3♣','3♠'], 'B':['4♣','2♠']}, {'P':['2♣','2♠'], 'B':['7♥','7♦']})]

class FixtureHandler(mock['Handler']):
    def do_GET(self):
        if self.path == '/squeeze' and 'pause_cards' in SimpleCookie(self.headers.get('Cookie','')):
            self.send_error(503, 'Card display temporarily unavailable')
            return
        super().do_GET()

with ThreadingHTTPServer(('127.0.0.1',0),FixtureHandler) as server:
    server.table = FixtureTable()
    if '--gateway' in argv:
        server.cookie_name = 'table_shoe_player'
        live = run_path(str(Path(__file__).with_name('baccarat-live-seat.py')))
        Thread(target=server.serve_forever, daemon=True).start()
        with live['seat_server']('127.0.0.1',0,server.server_port,live['LiveTableHandler']) as entry:
            print(entry.server_port, flush=True)
            entry.serve_forever()
    else:
        print(server.server_port, flush=True)
        server.serve_forever()
