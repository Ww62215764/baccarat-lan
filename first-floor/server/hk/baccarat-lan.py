import json
import random
import secrets
import threading
import time
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from sys import argv
from urllib.parse import urlsplit


ASSETS = Path(__file__).resolve().parent / 'baccarat-lan'
RANKS = ('A', *map(str, range(2, 11)), 'J', 'Q', 'K')
SUITS = '♠♥♦♣'
BET_KEYS = {'P', 'B', 'T', 'PP', 'BP', 'S6'}
PHASE_SECONDS = {'betting': 30, 'deal': 3.6, 'player': 45, 'banker': 45,
                 'playerThird': 24, 'bankerThird': 24, 'result': 7}
SQUEEZE_GROUPS = {'player': ('P', 0, 2), 'banker': ('B', 0, 2),
                  'playerThird': ('P', 2, 3), 'bankerThird': ('B', 2, 3)}
DECKS = 8
CUT_CARD = object()
# Simulated dealer placement. Macau's rule calls for at least about twelve cards at the back.
CUT_CARD_TAIL_RANGE = (12, 50)
MARKER_PAUSE = 1.1
SHOE_TIMING = {'cutAt': 2600, 'insertAt': 4100, 'loadAt': 5200, 'burnAt': 6500,
               'burnStep': 700, 'burnCount': DECKS}
PHASE_SECONDS['shoePrep'] = (SHOE_TIMING['burnAt'] + DECKS * SHOE_TIMING['burnStep'] + 500) / 1000


def point(card):
    return (RANKS.index(card[:-1]) + 1) % 10 if card[:-1] in RANKS[:10] else 0


def total(cards):
    return sum(map(point, cards)) % 10


def banker_draws(banker, third):
    if third is None:
        return banker <= 5
    if banker <= 2:
        return True
    if banker == 3:
        return third != 8
    return third in {4: range(2, 8), 5: range(4, 8), 6: (6, 7)}.get(banker, ())


def deal_hand(pull):
    p, b = [], []
    for hand in (p, b, p, b):
        hand.append(pull())
    p0, b0 = total(p), total(b)
    if max(p0, b0) < 8:
        if p0 <= 5:
            p.append(pull())
        if banker_draws(b0, point(p[2]) if len(p) == 3 else None):
            b.append(pull())
    return {'P': p, 'B': b}


def score(hand):
    p, b = (total(hand[s]) for s in ('P', 'B'))
    return {'result': 'P' if p > b else 'B' if b > p else 'T', 'P': p, 'B': b,
            'bankerCards': len(hand['B']),
            'playerPair': hand['P'][0][:-1] == hand['P'][1][:-1],
            'bankerPair': hand['B'][0][:-1] == hand['B'][1][:-1]}


def returns(stakes, hand, out):
    winner = out['result']
    lucky = winner == 'B' and out['B'] == 6
    # Factors include returning the original stake. Stakes are multiples of 100.
    payouts = {'P': 2 if winner == 'P' else int(winner == 'T'),
               'B': 1.5 if lucky else 2 if winner == 'B' else int(winner == 'T'),
               'T': 9 * (winner == 'T'), 'PP': 12 * out['playerPair'], 'BP': 12 * out['bankerPair'],
               'S6': (13 if len(hand['B']) == 2 else 21) if lucky else 0}
    return sum(int(value * payouts[key]) for key, value in stakes.items())


class Table:
    def __init__(self, clock=time.monotonic, minimum=100, maximum=100000):
        self.minimum, self.maximum = minimum, maximum
        self.lock = threading.Lock()
        self.clock = clock
        self.session = secrets.token_hex(8)
        self.players = {}
        self.bot_plan = []
        self.shoe = []
        self.history = []
        self.round = 0
        self.shoe_number = 0
        self.prepare_shoe(clock())

    def change(self, phase, now):
        self.phase = phase
        self.since = now
        self.deadline = now + PHASE_SECONDS[phase]
        self.done = set()
        if self.marker_phase == phase:
            self.deadline += MARKER_PAUSE

        group = SQUEEZE_GROUPS.get(phase)
        if group:
            bettors = [self.players[k] for k, bets in self.stakes.items() if bets.get(group[0])]
            if not any(not p.get('bot') for p in bettors):
                seconds = 1.5
                if bettors:
                    seconds = random.uniform(2.5, 4.0) if group[1] else random.uniform(4.0, 7.0)
                self.deadline = now + seconds + (MARKER_PAUSE if self.marker_phase == phase else 0)

    def prepare_shoe(self, now):
        rng = random.SystemRandom()
        cards = [rank + suit for _ in range(DECKS) for rank in RANKS for suit in SUITS]
        rng.shuffle(cards)
        cut = rng.randrange(len(cards) // 3, len(cards) * 2 // 3)
        self.shoe = cards[cut:] + cards[:cut]
        tail_cards = rng.randint(*CUT_CARD_TAIL_RANGE)
        self.shoe.insert(tail_cards, CUT_CARD)  # Cards are dealt from the end of the list.
        self.shoe_number += 1
        self.history = []
        self.burned = 0
        self.start_round(now, 'shoePrep')

    def start_round(self, now, phase='betting'):
        self.round += 1
        self.stakes = {}
        self.bot_plan = []
        self.hand = self.out = None
        self.marker_phase = self.marker_at = None
        self.tail = False
        self.change(phase, now)

    def deal(self):
        dealt = 0
        marker = None

        def pull():
            nonlocal dealt, marker
            card = self.shoe.pop()
            if card is CUT_CARD:
                marker = dealt
                card = self.shoe.pop()
            dealt += 1
            return card

        self.hand = deal_hand(pull)
        if marker is not None:
            if marker < 4:
                self.marker_phase = 'deal'
                self.marker_at = 900 + marker * 600
            else:
                self.marker_phase = 'playerThird' if marker == 4 and len(self.hand['P']) == 3 else 'bankerThird'
                self.marker_at = 0

    def settle(self, now):
        self.out = score(self.hand)
        self.history.append(self.out)
        for token, bets in self.stakes.items():
            self.players[token]['balance'] += returns(bets, self.hand, self.out)
        self.change('result', now)

    def simulate_bets(self, now):
        if self.phase != 'betting' or now >= self.deadline:
            return
        for token, player in list(self.players.items()):
            if not player.get('bot') or token in self.stakes:
                continue
            if player['balance'] < self.minimum:
                if not getattr(self, 'manages_seats', False):
                    del self.players[token]
                continue
            if player.get('break_round') or player['stay'] <= 0 or player.get('planned') == self.round:
                continue
            player['planned'] = self.round
            player['stay'] -= 1
            if player['rest'] > 0:
                player['rest'] -= 1
                continue
            style = player['style']
            if random.random() < (.22 if style == 'watch' else .09):
                player['rest'] = random.randint(0, 2) if style == 'watch' else 0
                continue
            side = player['preferred']
            if random.random() < .15:
                side = 'B' if side == 'P' else 'P'
                player['preferred'] = side
            units = player['units']
            if style == 'watch' and random.random() < .25:
                units = 3-units
            budget = min(player['balance'], self.maximum)
            main = min(units, budget // self.minimum) * self.minimum
            bets = {side: main}
            if style == 'mixed' and budget-main >= self.minimum and random.random() < .35:
                bets[random.choice(('BP','PP','S6'))] = self.minimum
            timing = {'early': (2, 10, 5), 'watch': (15, 27, 21), 'mixed': (7, 22, 13)}
            self.bot_plan.append(dict(token=token, bets=bets, delay=random.triangular(*timing[style])))
        for order in self.bot_plan:
            if order.get('finished') or now-self.since < order['delay']:
                continue
            self.bet(order['token'], dict(round=self.round, bets=order['bets']))
            order['finished'] = True

    def public_bets(self, viewer):
        totals = {'players': {}, 'bots': {}}
        for seat, bets in self.stakes.items():
            if seat == viewer:
                continue
            group = totals['bots' if self.players[seat].get('bot') else 'players']
            for key, value in bets.items():
                group[key] = group.get(key, 0) + value
        return totals

    def advance(self, now):
        if self.phase == 'shoePrep':
            elapsed = (now - self.since) * 1000
            count = min(DECKS, max(0, int((elapsed - SHOE_TIMING['burnAt']) // SHOE_TIMING['burnStep'])))
            if count > self.burned or now >= self.deadline:
                self.apply_progress(now, burn_to=count, transition=now >= self.deadline)
            return
        if self.phase == 'betting':
            self.simulate_bets(now)
        marker = self.phase == self.marker_phase
        show_tail = marker and not self.tail and (now - self.since) * 1000 >= self.marker_at
        pause = MARKER_PAUSE if marker else 0
        # A mobile browser may pause polling while the other side opens.
        # The confirmed stake reserves this turn until completion or its deadline.
        seats = {token for token in self.stakes if self.can_squeeze(token)}
        can_advance = self.phase in SQUEEZE_GROUPS and bool(seats) and seats <= self.done and now - self.since >= pause + 1.0
        transition = now >= self.deadline or can_advance
        if show_tail or transition:
            self.apply_progress(now, show_tail=show_tail, transition=transition)

    def apply_progress(self, now, *, burn_to=0, show_tail=False, transition=True):
        while self.burned < burn_to:
            self.shoe.pop()
            self.burned += 1
        if show_tail:
            self.tail = True
        if not transition:
            return
        if self.phase == 'shoePrep':
            self.change('betting', now)
        elif self.phase == 'betting':
            self.deal()
            self.change('deal', now)
        elif self.phase == 'deal':
            self.change('player', now)
        elif self.phase == 'player':
            self.change('banker', now)
        elif self.phase in ('banker', 'playerThird'):
            if self.phase == 'banker' and len(self.hand['P']) == 3:
                self.change('playerThird', now)
            elif len(self.hand['B']) == 3:
                self.change('bankerThird', now)
            else:
                self.settle(now)
        elif self.phase == 'bankerThird':
            self.settle(now)
        elif self.tail:
            self.prepare_shoe(now)
        else:
            self.start_round(now)

    def visit(self, token, now, *, new_token=None, opening_balance=88800):
        existing = self.players.get(token)
        if existing is not None:
            existing['seen'] = now
            return token
        token = new_token or secrets.token_urlsafe(22)
        self.players[token] = {'balance': opening_balance, 'seen': now}
        if opening_balance != 88800:
            self.players[token]['opening_balance'] = opening_balance
        return token

    def online_players(self, now):
        return sum(not p.get('bot') and now - p['seen'] <= 8 for p in self.players.values())

    @property
    def shoe_hand(self):
        return len(self.history) + (0 if self.phase == 'result' else 1)

    def snapshot(self, token, now):
        p, b, wait = [], [], []
        eligible = self.can_squeeze(token)
        if self.hand:
            p = self.hand['P'][:2] if self.phase not in ('deal', 'player') else []
            b = self.hand['B'][:2] if self.phase in ('playerThird', 'bankerThird', 'result') else []
            if self.phase in ('bankerThird', 'result'):
                p = self.hand['P'][:]
            if self.phase == 'result':
                b = self.hand['B'][:]
            if eligible:
                side, start, end = SQUEEZE_GROUPS[self.phase]
                wait = self.hand[side][start:end]
        return {'session': self.session, 'round': self.round, 'shoe': self.shoe_number, 'shoeHand': self.shoe_hand, 'phase': self.phase,
                'cutCardTailRange': CUT_CARD_TAIL_RANGE, 'limits': [self.minimum, self.maximum],
                'remaining': max(0, round((self.deadline - now) * 1000)),
                'shoeSetup': SHOE_TIMING if self.phase == 'shoePrep' else None,
                'markerAt': self.marker_at if self.phase == self.marker_phase else None,
                'markerPause': round(MARKER_PAUSE * 1000), 'tail': self.tail,
                'elapsed': round((now - self.since) * 1000), 'open': {'P': p, 'B': b},
                'squeeze': wait, 'canSqueeze': eligible, 'holdsSqueeze': True, 'tableSqueezing': bool(SQUEEZE_GROUPS.get(self.phase) and any(b.get(SQUEEZE_GROUPS[self.phase][0]) for b in self.stakes.values())), 'done': token in self.done, 'outcome': self.out,
                'history': self.history[:], 'publicBets': self.public_bets(token),
                'botSeats': sum(bool(player.get('bot')) for player in self.players.values()), 'confirmed': self.stakes.get(token, {}),
                'balance': self.players[token]['balance'],
                'net': returns(self.stakes[token], self.hand, self.out) - sum(self.stakes[token].values())
                       if self.out and token in self.stakes else None,
                'online': self.online_players(now)}

    def mark_done(self, token):
        self.done.add(token)

    def can_squeeze(self, token):
        group = SQUEEZE_GROUPS.get(self.phase)
        return bool(group and not self.players[token].get('bot') and self.stakes.get(token, {}).get(group[0]))

    def spendable(self, token):
        return self.players[token]['balance']

    def bet(self, token, body):
        if type(body.get('round')) is not int or body['round'] != self.round:
            return '本局已经封盘。'
        bets = body.get('bets')
        if token in self.stakes and isinstance(bets, dict) and all(type(v) is int for v in bets.values()) and self.stakes[token] == bets:
            return None
        if self.phase != 'betting':
            return '本局已经封盘。'
        if not isinstance(bets, dict) or not bets or not set(bets) <= BET_KEYS or any(
            type(value) is not int or value < self.minimum or value % self.minimum for value in bets.values()
        ):
            return '请选择筹码和投注位置。'
        if token in self.stakes:
            return '本局已确认投注。'
        stake = sum(bets.values())
        if stake > self.maximum or stake > self.spendable(token):
            return '超出桌限或测试积分余额。'
        self.players[token]['balance'] -= stake
        self.stakes[token] = bets
        return None


class Handler(BaseHTTPRequestHandler):
    def visit_player(self, table, identity, now):
        return table.visit(identity, now)

    routes = {'/': ('index.html', 'text/html; charset=utf-8'),
              '/squeeze': ('squeeze.html', 'text/html; charset=utf-8'),
              '/table.js': ('table.js', 'text/javascript; charset=utf-8'),
              '/roads.js': ('roads.js', 'text/javascript; charset=utf-8'),
              '/table.css': ('table.css', 'text/css; charset=utf-8'),
              '/dealer-606.jpg': ('dealer-606.jpg', 'image/jpeg'),
              '/dealer.webp': ('dealer.webp', 'image/webp')}

    def reply(self, status, data, kind, cookie=None):
        self.send_response(status)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        if cookie:
            name = getattr(self.server, 'cookie_name', 'table_player')
            self.send_header('Set-Cookie', f'{name}={cookie}; HttpOnly; SameSite=Strict; Path=/')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == '/api/state':
            self.api(path, {})
        elif path == '/practice':
            file = ASSETS.parent / 'sites' / 'mobile-squeeze' / 'dist' / 'index.html'
            self.reply(200, file.read_bytes(), 'text/html; charset=utf-8')
        elif path in self.routes:
            name, content_type = self.routes[path]
            file = ASSETS / name
            if file.is_file():
                self.reply(200, file.read_bytes(), content_type)
            else:
                self.send_error(404)
        else:
            self.send_error(404)

    def do_POST(self):
        path = urlsplit(self.path).path
        if path not in ('/api/bet', '/api/done'):
            self.send_error(404)
            return
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 2048:
                raise ValueError('invalid length')
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise ValueError('invalid object')
        except (ValueError, UnicodeError):
            self.send_error(400)
            return
        self.api(path, body)

    def api(self, path, body):
        table = self.server.table
        cookies = SimpleCookie(self.headers.get('Cookie', ''))
        key = cookies.get(getattr(self.server, 'cookie_name', 'table_player'))
        old = key.value if key else None
        tickets = getattr(self.server, 'tickets', None)
        with table.lock:
            seat = tickets.get(self.headers.get('X-Table-Seat'), old) if tickets is not None else old
        legacy = None
        if getattr(self.server, 'previous_port', None):
            if not seat and getattr(self.server, 'import_shoe_cookie', False) and 'table_shoe_player' in cookies:
                legacy = ('table_shoe_player', cookies['table_shoe_player'].value)
            elif not seat and 'table_player' in cookies:
                legacy = ('table_player', cookies['table_player'].value)
        identity = seat or (legacy[1] if legacy else None)
        imported = None
        if legacy:
            with table.lock:
                known = identity in table.players
            if not known:
                try:
                    imported = self.previous_balance(*legacy)
                except (OSError, ValueError):
                    self.send_error(503, 'Previous table is settling. Retry shortly.')
                    return
        with table.lock:
            now = table.clock()
            if imported is not None:
                table.players.setdefault(identity, {'balance': imported, 'seen': now})
            token = self.visit_player(table, identity, now)
            table.advance(now)
            error = None
            if path == '/api/bet':
                error = table.bet(token, body)
            elif path == '/api/done':
                if body.get('round') == table.round and body.get('phase') == table.phase:
                    if table.can_squeeze(token):
                        table.mark_done(token)
                    else:
                        error = '未投注這一方，只可觀牌。'
            state = table.snapshot(token, now)
            payload = {'state': state, 'error': error}
            if tickets is not None:
                player = table.players[token]
                if 'ticket' not in player:
                    player['ticket'] = secrets.token_urlsafe(32)
                    tickets[player['ticket']] = token
                payload['seatTicket'] = player['ticket']
        self.reply(409 if error else 200, json.dumps(payload).encode(),
                   'application/json', token if old != token else None)

    def previous_balance(self, cookie_name, token):
        # Cookies span ports. Read the settled balance once from the retiring LAN table.
        if len(token) != 30 or not all(c.isascii() and (c.isalnum() or c in '-_') for c in token):
            return None
        conn = HTTPConnection(self.server.server_address[0], self.server.previous_port, timeout=2)
        try:
            conn.request('GET', '/api/state', headers={'Cookie': cookie_name + '=' + token})
            response = conn.getresponse()
            if response.status != 200:
                raise OSError('Previous table unavailable')
            issued = response.getheader('Set-Cookie')
            if issued:
                previous = SimpleCookie(issued).get('table_shoe_player')
                if not previous or previous.value != token:
                    return None
            state = json.loads(response.read())['state']
            if state['confirmed'] and state['phase'] != 'result':
                raise ValueError('Hand in progress')
            return state['balance']
        finally:
            conn.close()

    def log_message(self, *_):
        pass


if __name__ == '__main__':
    host, port, *previous = argv[1:]
    with ThreadingHTTPServer((host, int(port)), Handler) as server:
        server.table = Table()
        if previous and previous[0] == '--successor':
            source_port, settled_shoe, settled_round = map(int, previous[1:])
            server.previous_port = source_port
            server.import_shoe_cookie = True
            server.tickets = {}
            server.table.shoe_number = settled_shoe + 1
            server.table.round = settled_round + 1
            server.cookie_name = 'table_cut_player'
        elif previous:
            server.previous_port = int(previous[0])
            server.cookie_name = 'table_shoe_player'
        print(f'http://{host}:{port}/', flush=True)
        server.serve_forever()
