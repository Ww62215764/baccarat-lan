"""LAN hall and independent B001–B108 tables."""
import json
import argparse
import copy
import sqlite3
import ssl
import socket
import hmac
import hashlib
import logging
from logging.handlers import RotatingFileHandler
import random
import secrets
import signal
from itertools import groupby
from collections import deque
import os
from contextlib import ExitStack, nullcontext, contextmanager
from concurrent.futures import ThreadPoolExecutor
import re
import threading
import time
from http.server import ThreadingHTTPServer
from http.cookies import SimpleCookie
from pathlib import Path
from runpy import run_path
from types import SimpleNamespace
from urllib.parse import urlsplit, parse_qs, quote

root = Path(__file__).resolve().parent
engine = run_path(str(root / 'baccarat-lan.py'))
TABLE_COUNT = 108


def limits_for(n):
    if 2 <= n <= 21 or 51 <= n <= 73:
        return 10, 10000
    if n <= 35 or 74 <= n <= 90:
        return 100, 100000
    if n <= 45 or 91 <= n <= 102:
        return 500, 500000
    return 1000, 1000000


def seat_profile(player, style):
    player.update(style=style, units={'early': 1, 'watch': random.randint(1, 2), 'mixed': 5}[style],
                  rest=0, stay=random.randint(3, 7), planned=None)


POOL_SIZE = 2000
TABLE_CAPACITY = 30
BATCH_SIZE = 3
waiting = deque()


def new_bot():
    player = dict(bot=True, preferred=random.choice(('P', 'B')), seen=0,
                  audit_id=secrets.token_hex(8), balance=200*random.choice((10,100,500,1000)))
    seat_profile(player, random.choice(('early','watch','mixed')))
    return secrets.token_urlsafe(22), player


def fill_pool():
    seated = sum(sum(bool(p.get('bot')) for p in room.table.players.values()) for room in rooms.values())
    for _ in range(len(waiting)):
        key,player = waiting.popleft()
        if player['balance'] >= 10:
            waiting.append((key,player))
    for _ in range(POOL_SIZE - seated - len(waiting)):
        waiting.append(new_bot())


@contextmanager
def try_lock(lock):
    acquired = lock.acquire(blocking=False)
    try:
        yield acquired
    finally:
        if acquired:
            lock.release()


def road_pattern(history):
    runs = [sum(1 for _ in g) for _,g in groupby(h['result'] for h in history if h['result'] != 'T')]
    best = runs[-1] if runs and runs[-1] >= 4 else 0
    label = history and next((h['result'] for h in reversed(history) if h['result'] != 'T'), None) if best else None
    for cycle in ((1,), (2,), (1,2)):
        for offset in range(len(cycle)):
            length = full = 0
            for i, size in enumerate(reversed(runs)):
                expected = cycle[(offset-i) % len(cycle)]
                if size != expected and not (i == 0 and size < expected):
                    break
                length += size
                full += size == expected
            if full >= 4 and length > best:
                best, label = length, cycle
    return label, best


def road_score(history):
    return road_pattern(history)[1]


stock = run_path(str(root/'baccarat-inventory.py'))
inventory = None


class RoadTable(engine['Table']):
    @property
    def pool(self):
        return inventory

    def payout(self, bets):
        return engine['returns'](bets, self.hand, self.out)

    def bet(self, token, body):
        inventory = self.pool
        if inventory is None or self.players[token].get('bot') or token in self.stakes:
            return super().bet(token,body)
        # The HTTP handler already holds the table lock. Reservations serialize across tables.
        with inventory.lock:
            error = super().bet(token,body)
            if error:
                return error
            accepted = self.stakes[token]
            try:
                needed = stock['liability'](stock['human_bets'](self))
                s = inventory.snapshot()
                if s['balance'] is None:
                    return '共享库存尚未设置，请稍后再试。'
                if needed > s['available'] + inventory.reserved.get(self.session,0):
                    return '本次下注超出可承接额度，请减少筹码。'
                inventory.reserved[self.session] = needed
                accepted = None
            finally:
                if accepted is not None:
                    self.players[token]['balance'] += sum(self.stakes.pop(token).values())

    def settle(self, now):
        if self.phase == 'result':
            return
        inventory = self.pool
        previous = road_pattern(self.history)[0]
        super().settle(now)
        if previous and previous != road_pattern(self.history)[0]:
            for token, player in self.players.items():
                if player.get('bot') and not player.get('break_round'):
                    player.update(break_round=self.round, settled_bet=dict(self.stakes.get(token, {})))

        if inventory is not None:
            inventory.account(self)

    manages_seats = True



class NoCoveredHand(Exception):
    pass


class SharedTable(RoadTable):
    journal_seq = 0
    void_round = None

    def persist(self):
        # Caller holds the pool lock and owns the SQLite transaction.
        data = table_record(self,self.clock())
        data["journal_seq"] = self.journal_seq + 1
        data["saved_at"] = time.time()
        self.pool.db.execute('INSERT OR REPLACE INTO room_journal VALUES(?,?)',
                             (self.session,json.dumps(data,allow_nan=False)))
        return data["journal_seq"]

    def mark_done(self, token):
        if token not in self.done:
            super().mark_done(token)
            try:
                self.save_progress()
            except Exception:
                self.done.discard(token)
                raise

    def spendable(self, token):
        if self.pool is not None and not self.players[token].get('bot'):
            return self.pool.wallet_balance(self,token)
        return super().spendable(token)

    def save_progress(self, wager_token=None, refunded=None):
        if self.pool is not None:
            with self.pool.lock:
                with self.pool.transaction():
                    if wager_token is not None:
                        self.pool.record_seat(self,wager_token)
                    if refunded is not None:
                        balance,floor = self.pool.db.execute('SELECT balance,floor FROM pool').fetchone()
                        self.pool.round_event(refunded,'refund',0,balance,floor)
                        for token in refunded.stakes:
                            self.pool.record_seat(self,token)
                    sequence = self.persist()
                self.journal_seq = sequence

    def bet(self, token, body):
        with self.pool.lock if self.pool is not None else nullcontext():
            original_balance = self.players[token]["balance"]
            already = token in self.stakes
            error = engine['Table'].bet(self,token,body)
            if not error and not already:
                try:
                    self.save_progress(wager_token=token)
                except Exception:
                    self.stakes.pop(token)
                    self.players[token]["balance"] = original_balance
                    raise
            return error

    def settle(self, now):
        if self.phase == 'result':
            return
        # The caller holds the table lock. Publish the new hand result only
        # after its ledger, wallet balances and road have committed together.
        staged = copy.copy(self)
        staged.players = {key:dict(player) for key,player in self.players.items()}
        staged.history = self.history.copy()
        RoadTable.settle(staged, now)
        vars(self).update(vars(staged))

    def deal(self):
        bets = stock['human_bets'](self)
        if not bets or self.pool is None:
            return super().deal()
        with self.pool.lock:
            available = self.pool.snapshot()['available']
            original = self.shoe.copy()
            marker = engine['CUT_CARD']
            rng = random.SystemRandom()
            # Try the actual next hand first. Only a shortfall changes the shoe.
            for attempt in range(257):
                if attempt:
                    cards = [card for card in original if card is not marker]
                    rng.shuffle(cards)
                    if marker in original:
                        cards.insert(original.index(marker),marker)
                    self.shoe = cards
                self.marker_phase = self.marker_at = None
                super().deal()
                if self.exposure(bets) <= available:
                    return
            self.shoe = original
            raise NoCoveredHand()

    def exposure(self, bets):
        paid = engine['returns'](bets,self.hand,engine['score'](self.hand))
        return max(0,paid-sum(bets.values()))

    def apply_progress(self, now, **changes):
        # Polls with no card, marker or phase changes never enter this path.
        staged = copy.copy(self)
        if self.phase in ('betting', 'shoePrep'):
            staged.shoe = self.shoe.copy()  # preserve cut-card identity
        pool = self.pool
        with pool.lock if pool is not None else nullcontext():
            voided = False
            try:
                super(SharedTable, staged).apply_progress(now, **changes)
            except NoCoveredHand:
                staged.players = {k:dict(p) for k,p in self.players.items()}
                for token,bets in staged.stakes.items():
                    staged.players[token]['balance'] += sum(bets.values())
                staged.start_round(now)
                staged.void_round = staged.round
                voided = True
            # settle() already committed the result, wallets and ledger together.
            if staged.phase != 'result':
                reserve = (staged.exposure(stock['human_bets'](staged))
                           if self.phase == 'betting' and staged.phase == 'deal' and pool is not None else 0)
                staged.save_progress(refunded=self if voided else None)
                if pool is not None and self.phase == 'betting':
                    if reserve:
                        pool.reserved[self.session] = reserve
                    else:
                        pool.reserved.pop(self.session, None)
            vars(self).update(vars(staged))
            if voided:
                audit.warning('Inventory test void: session=%s round=%s refunded',self.session,self.round-1)

    def snapshot(self, token, now):
        state = super().snapshot(token,now)
        state['balance'] = self.spendable(token)
        if self.pool is not None and self.pool.owners.get(self.pool.seat_key(self,token)):
            state['walletScope'] = self.pool.seat_key(self,token)[:20]
        state['refundedRound'] = getattr(self,'void_round',None) == self.round
        return state


rooms = {n: SimpleNamespace(table=SharedTable(minimum=limits_for(n)[0], maximum=limits_for(n)[1]),
                            cookie_name=f'baccarat_B{n:03}') for n in range(1, TABLE_COUNT+1)}
for number,room in rooms.items():
    room.table.number = number


audit = logging.getLogger('baccarat.moves')


def look_delay(style):
    low, high = {'early': (5, 18), 'mixed': (12, 36), 'watch': (30, 75)}[style]
    return random.uniform(low, high)


def visit_delay(occupied, score=0):
    # Long-running patterns draw more visits, with a longer pause near capacity.
    pace = 0.6 if score >= 6 else 1
    low = (2 + occupied * .65) * pace
    high = (8 + occupied * 1.7 + max(0, occupied - 8) * 4) * pace
    return random.uniform(low, high)


def move_seats():
    now = time.time()
    candidates = []
    departures = []
    for n, room in rooms.items():
        t = room.table
        with try_lock(t.lock) as ready:
            if not ready or t.phase != 'betting':
                continue
            bots = [(key,p) for key,p in t.players.items() if p.get('bot')]
            for key,p in bots:
                if key not in t.stakes and (p.get('break_round') or p['stay'] <= 0 or p['balance'] < t.minimum):
                    departures.append((n,key))
            if now >= getattr(room, 'next_visit', 0) and len(bots) < TABLE_CAPACITY and t.deadline-time.monotonic() >= 5:
                score = road_score(t.history)
                if score:
                    candidates.append((score, n))
    random.shuffle(departures)
    # Reserve part of each batch for admissions during a mass departure.
    removed = 0
    for n,key in departures[:2 if candidates else BATCH_SIZE]:
        t = rooms[n].table
        with try_lock(t.lock) as ready:
            if not ready or key in t.stakes or t.phase != 'betting':
                continue
            player = t.players.pop(key)
            remaining = sum(bool(p.get('bot')) for p in t.players.values())
            rooms[n].next_visit = max(getattr(rooms[n], 'next_visit', 0), now + visit_delay(remaining))
            player['look_after'] = now + look_delay(player['style'])
            player['last_table'] = n
            player.setdefault('audit_id', secrets.token_hex(8))
            t.bot_plan[:] = [order for order in t.bot_plan if order['token'] != key]
            if player['balance'] >= 10:
                waiting.append((key,player))
            else:
                waiting.append(new_bot())
            removed += 1
            audit.info(json.dumps(dict(time=time.time(),bot=player['audit_id'],source=n,destination=0,
                                       reason='break' if player.get('break_round') else 'leave',
                                       settledRound=player.get('break_round'),settledBet=player.get('settled_bet',{}))))
    random.shuffle(candidates)
    candidates.sort(key=lambda item:item[0], reverse=True)
    admitted = 0
    for _ in range(min(48,len(waiting))):
        if not candidates or admitted+removed >= BATCH_SIZE:
            break
        key,player = waiting.popleft()
        if 'look_after' not in player:
            player['look_after'] = now + look_delay(player['style'])
        if player['look_after'] > now:
            waiting.append((key,player))
            continue
        player['look_after'] = now + look_delay(player['style'])
        for score,n in candidates[:]:
            t = rooms[n].table
            if n == player.get('last_table') or player['balance'] < t.minimum:
                continue
            with try_lock(t.lock) as ready:
                if not ready:
                    continue
                count = sum(bool(p.get('bot')) for p in t.players.values())
                if getattr(rooms[n], 'next_visit', 0) > now or count >= TABLE_CAPACITY or t.phase != 'betting' or t.deadline-time.monotonic() < 5:
                    candidates.remove((score,n))
                    continue
                rooms[n].next_visit = now + visit_delay(count+1, score)
                candidates.remove((score,n))
                if player['style'] == 'watch' and random.random() < .45:
                    waiting.append((key,player))
                    break
                player.update(stay=random.randint(3,7), planned=None)
                broken = player.pop('break_round',None)
                player.pop('settled_bet',None)
                t.players[key] = player
                admitted += 1
                audit.info(json.dumps(dict(time=time.time(),bot=player['audit_id'],source=player.get('last_table',0),
                                           destination=n,reason='admit',settledRound=broken,destScore=score)))
                break
        else:
            waiting.append((key,player))


def summary(session,shoe,phase,remaining,history,known):
    revision = f'{session}-{shoe}-{len(history)}'
    row = dict(revision=revision,phase=phase,remaining=max(0,int(remaining)))
    if known != revision:
        row['history'] = list(history)
    return row


def cache_room(room):
    t = room.table
    # Histories are immutable after publication by SharedTable.settle().
    room.view = (t.session,t.shoe_number,t.phase,t.deadline,t.history,t.minimum,t.maximum,
                 tuple(p['seen'] for p in t.players.values() if not p.get('bot')),
                 sum(bool(p.get('bot')) for p in t.players.values()))


def lobby_row(room, now, known):
    with try_lock(room.table.lock) as ready:
        if ready:
            cache_room(room)
    session,shoe,phase,deadline,history,lo,hi,seen,bots = room.view
    return dict(summary(session,shoe,phase,(deadline-now)*1000,history,known),
                limits=[lo,hi],online=sum(now-s <= 8 for s in seen),botSeats=bots)


for room in rooms.values():
    cache_room(room)

class Hall(engine['Handler']):
    confirmation_locks = [threading.Lock() for _ in range(64)]

    def identify(self):
        if hasattr(self, 'wallet_id'):
            return self.wallet_id
        self.cookies = SimpleCookie(self.headers.get('Cookie', ''))
        cookie = self.cookies.get('baccarat_session')
        self.wallet_id = inventory.session_account(cookie.value) if cookie and isinstance(self.connection,ssl.SSLSocket) else None
        return self.wallet_id

    def room_token(self, room):
        return hmac.digest(self.wallet_id.encode(),room.cookie_name.encode(),'sha256').hex()

    def visit_player(self, table, identity, now):
        token = self.room_token(self.server)
        token = next((k for k in table.stakes if self.owned_seat(table,k)),token)
        token = table.visit(token,now,new_token=token,opening_balance=0)
        inventory.link_seat(table,token,self.wallet_id)
        return token

    def owned_seat(self, table, token):
        return inventory.owners.get(inventory.seat_key(table,token)) == self.wallet_id

    def end_headers(self):
        if hasattr(self,'login_cookie'):
            age = 30*86400 if self.login_cookie else 0
            self.send_header('Set-Cookie',f'baccarat_session={self.login_cookie}; Max-Age={age}; Secure; HttpOnly; SameSite=Lax; Path=/')
        super().end_headers()

    def reply(self, status, data, kind, cookie=None):
        # Only account login may issue an identity cookie.
        return super().reply(status,data,kind)

    def pending_table(self):
        if not self.identify():
            return
        for number,room in rooms.items():
            t = room.table
            if not t.stakes or t.phase == 'result':
                continue
            if any(self.owned_seat(t,k) for k in tuple(t.stakes) if k in t.players):
                with t.lock:
                    for token in t.stakes:
                        if t.phase!='result' and self.owned_seat(t,token):
                            return f'/B{number:03}/'

    def resume_response(self, target):
        return self.reply(409,json.dumps({'resume':target}).encode(),'application/json')

    def api(self, path, body):
        if not self.identify():
            return self.reply(401,b'{"login":true}','application/json')
        try:
            guard = self.confirmation_locks[hash(self.wallet_id) % len(self.confirmation_locks)]
            with guard if path == '/api/bet' else nullcontext():
                target = self.pending_table()
                if target and rooms[int(target[2:5])] is not self.server:
                    return self.resume_response(target)
                return super().api(path,body)
        except sqlite3.Error:
            audit.exception('Table database temporarily unavailable')
            return self.reply(503,b'{"retry":true}', 'application/json')

    def read_json(self):
        size = int(self.headers.get('Content-Length','0'))
        if not 0 < size <= 2048 or self.headers.get_content_type()!='application/json':
            raise ValueError('请提交 JSON 格式的参数')
        data = json.loads(self.rfile.read(size))
        if not isinstance(data,dict):
            raise ValueError('参数无效')
        return data

    def account_request(self, logout=False):
        if not isinstance(self.connection,ssl.SSLSocket):
            return self.reply(403,b'{"error":"HTTPS required"}','application/json')
        try:
            data = self.read_json()
            self.identify()
            if logout:
                if self.pending_table():
                    return self.reply(409,json.dumps(dict(error='本局结算后可以退出账号')).encode(),'application/json')
                cookie = self.cookies.get('baccarat_session')
                if cookie:
                    inventory.logout(cookie.value)
                self.login_cookie = ''
            else:
                self.wallet_id = inventory.login(data.get('name'),data.get('password'))
                self.login_cookie = inventory.issue_session(self.wallet_id)
            return self.reply(200,b'{}','application/json')
        except BlockingIOError:
            return self.reply(503,json.dumps(dict(error='登录繁忙，请重试')).encode(),'application/json')
        except (ValueError,TypeError) as e:
            return self.reply(400,json.dumps(dict(error=str(e))).encode(),'application/json')
        except sqlite3.Error:
            return self.reply(503,b'{"retry":true}','application/json')

    def inventory_request(self, post, action="state"):
        if not isinstance(self.connection,ssl.SSLSocket):
            return self.reply(403,b'{"error":"HTTPS required"}','application/json')
        expected = ('Bearer '+inventory.key).encode()
        if not hmac.compare_digest(self.headers.get('Authorization','').encode(),expected):
            return self.reply(403,b'{}','application/json')
        try:
            if post:
                data = self.read_json()
                if action == 'accounts':
                    if set(data) != {'name','password'}:
                        raise ValueError('建号仅接受账号名与密码，加分请单独下单')
                    result = inventory.create_account(data['name'],data['password'])
                elif action == 'credits':
                    result = inventory.credit(data.get('name'),data.get('amount'),data.get('order'))
                else:
                    result = inventory.configure(data)
            elif action == 'history':
                cursor = parse_qs(urlsplit(self.path).query).get('before',[None])[0]
                result = inventory.history(int(cursor) if cursor is not None else None)
            elif action == 'orders':
                with inventory.lock:
                    result = inventory.credit_order(urlsplit(self.path).path.rsplit('/',1)[1])
            elif action == 'balance':
                name = parse_qs(urlsplit(self.path).query).get('name',[''])[0]
                with inventory.lock:
                    row = inventory.db.execute('SELECT id FROM accounts WHERE name=?',(name,)).fetchone()
                    result = inventory.account_info(row[0]) if row else None
            else:
                result = inventory.snapshot()
            if result is None:
                return self.reply(404,b'{"error":"not found"}','application/json')
            return self.reply(200,json.dumps(result).encode(),'application/json')
        except (ValueError,TypeError) as e:
            return self.reply(409,json.dumps(dict(error=str(e))).encode(),'application/json')
        except sqlite3.Error:
            return self.reply(503,json.dumps(dict(error='数据库暂时不可用，请重试。')).encode(),'application/json')

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path in ('/','/login','/docs/testing') or re.fullmatch(r'/B\d{3}/',url.path):
            if not isinstance(self.connection,ssl.SSLSocket):
                if not self.server.tls_context:
                    return self.reply(503,b'HTTPS certificate required','text/plain')
                host,port=self.server.server_address[:2]
                return self.redirect(f'https://{host}:{port}'+self.path)
            if url.path=='/docs/testing':
                return self.reply(200,(root/'baccarat-lan'/'integration.html').read_bytes(),'text/html; charset=utf-8')
            if url.path=='/login':
                return self.reply(200,(root/'baccarat-lan'/'login.html').read_bytes(),'text/html; charset=utf-8')
            if not self.identify():
                return self.redirect('/login?next='+quote(self.path,safe=''))
            target = self.pending_table()
            if target and target != url.path:
                return self.redirect(target)
        if url.path == '/admin/inventory':
            if not isinstance(self.connection,ssl.SSLSocket):
                if not self.server.tls_context:
                    return self.reply(503,b'Admin HTTPS certificate required','text/plain')
                host,port = self.server.server_address[:2]
                self.send_response(303)
                self.send_header('Location',f'https://{host}:{port}/admin/inventory')
                self.send_header('Cache-Control','no-store')
                self.end_headers()
                return
            return self.reply(200,(root/'baccarat-lan'/'inventory.html').read_bytes(),'text/html; charset=utf-8')
        if url.path == '/account/me':
            if not self.identify():
                return self.reply(401,b'{"login":true}','application/json')
            return self.reply(200,json.dumps(inventory.account_info(self.wallet_id)).encode(),'application/json')
        if url.path.startswith('/admin/inventory/orders/'):
            return self.inventory_request(False,'orders')
        if url.path == '/admin/inventory/accounts/balance':
            return self.inventory_request(False,'balance')
        if url.path == '/admin/inventory/state':
            return self.inventory_request(False)
        if url.path == '/admin/inventory/history':
            return self.inventory_request(False,'history')
        if url.path == '/':
            return self.reply(200,(root/'baccarat-lan'/'hall108.html').read_bytes(),'text/html; charset=utf-8')
        if url.path == '/status':
            if 'v=' in url.query:
                if not self.identify():
                    return self.reply(401,b'{"login":true}','application/json')
                target = self.pending_table()
                if target:
                    return self.resume_response(target)
            versions = parse_qs(url.query).get('v',[''])[0].split(',')+['']*TABLE_COUNT
            now = time.monotonic()
            rows = [lobby_row(room,now,versions[n-1]) for n,room in rooms.items()]
            return self.reply(200,json.dumps(rows,separators=(',',':')).encode(),'application/json')
        if url.path in self.routes and url.path != '/':
            return super().do_GET()
        self.route(False)

    def do_POST(self):
        if self.path in ('/account/login','/account/logout'):
            return self.account_request(logout=self.path.endswith('logout'))
        if self.path=='/admin/inventory/credits':
            return self.inventory_request(True,'credits')
        if self.path=='/admin/inventory/accounts':
            return self.inventory_request(True,'accounts')
        if self.path == '/admin/inventory/state':
            return self.inventory_request(True)
        self.route(True)

    def redirect(self, target):
        self.send_response(303)
        self.send_header('Location',target)
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length','0')
        self.end_headers()

    def route(self,post):
        match = re.fullmatch(r'/B(\d{3})(/|/api/(?:state|bet|done))',urlsplit(self.path).path)
        room = rooms.get(int(match[1])) if match else None
        if not room:
            return self.send_error(404)
        self.server = room
        self.path = match[2]
        if self.path == '/' and not post:
            data=(engine['ASSETS']/'index.html').read_bytes().replace(b'B001',('B'+match[1]).encode())
            low,high = room.table.minimum,room.table.maximum
            data=data.replace(b'class="desk-limit"', f'class="desk-limit" data-min="{low}" data-max="{high}"'.encode())
            data=data.replace('100 – 100,000'.encode(), f'{low:,} – {high:,}'.encode())
            return self.reply(200,data,'text/html; charset=utf-8')
        if post:
            return super().do_POST()
        super().do_GET()


def table_record(t,now):
    row = {k: v for k, v in vars(t).items() if k not in ('lock', 'clock', 'number')}
    row.update(shoe=[None if card is engine['CUT_CARD'] else card for card in t.shoe],
               done=sorted(t.done), since=t.since-now, deadline=t.deadline-now,
               players={k: dict(v, seen=v['seen']-now) for k, v in t.players.items()})
    return row


def save_rooms(path):
    with ExitStack() as locks:
        for room in rooms.values():
            locks.enter_context(room.table.lock)
        now = time.monotonic()
        data = {}
        for n, room in rooms.items():
            t = room.table
            row = table_record(t,now)
            data[n] = row
        tmp = path.with_suffix('.tmp')
        with tmp.open('w', encoding='utf8') as out:
            json.dump(dict(version=2, rooms=data, waiting=list(waiting),
                           next_visits={n:getattr(room, "next_visit", 0) for n,room in rooms.items()} ), out, allow_nan=False)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, path)


def restore_rooms(path, pool=None):
    with path.open(encoding='utf8') as src:
        doc = json.load(src)
    if doc['version'] not in (1,2) or set(doc['rooms']) != {str(n) for n in rooms}:
        raise ValueError('Incomplete hall checkpoint')
    waiting.clear()
    waiting.extend(doc.get('waiting', []))
    now = time.monotonic()
    recovered = {}
    for n, room in rooms.items():
        room.next_visit = doc.get('next_visits', {}).get(str(n), time.time() + random.uniform(3, 20))
        row = doc['rooms'][str(n)]
        if pool is not None:
            saved = pool.db.execute('SELECT state FROM room_journal WHERE session=?',(row['session'],)).fetchone()
            if saved:
                latest = json.loads(saved[0])
                if latest.get('journal_seq',0) > row.get('journal_seq',0):
                    recovered[n] = latest.pop("saved_at")
                    elapsed = max(0,time.time()-recovered[n])
                    for field in ("since","deadline"):
                        latest[field] -= elapsed
                    row = latest
        # Legacy tables used fixed limits and did not store them on the instance.
        if 'minimum' not in row and 'maximum' not in row:
            row.update(minimum=100, maximum=100000)
        row.setdefault('bot_plan', [])
        if set(row)-{'journal_seq','void_round'} != set(vars(room.table)) - {'lock', 'clock','number','journal_seq','void_round'}:
            raise ValueError('Unexpected table fields')
        row['shoe'] = [engine['CUT_CARD'] if c is None else c for c in row['shoe']]
        row['done'] = set(row['done'])
        for key in ('since', 'deadline'):
            row[key] += now
        for player in row['players'].values():
            player['seen'] += now
            if player.get('bot') and 'style' not in player:
                seat_profile(player, random.choice(('early','watch','mixed')))
        for order in row['bot_plan']:
            if 'bets' not in order:
                order['bets'] = {order['side']: order['amount']}
            if order['token'] in row['players']:
                row['players'][order['token']]['planned'] = row['round']
        vars(room.table).update(row)
        room.table.minimum, room.table.maximum = limits_for(n)

    # An older hall checkpoint may place a recovered room's bots elsewhere.
    if recovered:
        seen = set()
        for n in sorted(rooms,key=lambda n:recovered.get(n, 0),reverse=True):
            t = rooms[n].table
            for token,p in list(t.players.items()):
                if not p.get('bot'):
                    continue
                if token in seen:
                    del t.players[token]
                    t.stakes.pop(token,None)
                    t.bot_plan[:] = [o for o in t.bot_plan if o['token']!=token]
                seen.add(token)
        retained = [(k,p) for k,p in waiting if k not in seen]
        waiting.clear()
        waiting.extend(retained)


def retire_anonymous(room_map, pool):
    """Run before opening the hall. Each revised journal and the migration marker commit together."""
    key = 'account-login-v1'
    updates = []
    with pool.lock, pool.transaction():
        if pool.db.execute('SELECT 1 FROM migrations WHERE name=?',(key,)).fetchone():
            return 0
        for room in room_map.values():
            table = room.table
            obsolete = {k for k,p in table.players.items() if not p.get('bot') and
                        pool.seat_key(table,k) not in pool.owners}
            if obsolete:
                staged = copy.copy(table)
                staged.players = {k:v for k,v in table.players.items() if k not in obsolete}
                staged.stakes = {k:v for k,v in table.stakes.items() if k not in obsolete}
                staged.done = table.done-obsolete
                staged.bot_plan = [o for o in table.bot_plan if o['token'] not in obsolete]
                staged.journal_seq = staged.persist()
                updates.append((table,staged))
        pool.db.execute('INSERT INTO migrations VALUES(?)',(key,))
    for table,staged in updates:
        vars(table).update(vars(staged))
    return len(updates)


def restore_reservations(room_map, pool):
    # A committed hand is the source of truth for its unposted payout.
    with pool.lock:
        holds = {}
        for room in room_map.values():
            table = room.table
            if table.hand and table.phase != 'result':
                amount = table.exposure(stock['human_bets'](table))
                if amount:
                    holds[table.session] = amount
        pool.reserved = holds


def advance_one(number, room, retry_after, now):
    if now < retry_after.get(number,0):
        return
    try:
        with try_lock(room.table.lock) as ready:
            if ready:
                room.table.advance(now)
                retry_after.pop(number,None)
    except Exception:
        audit.exception('Table B%03d advance failed; retrying',number)
        retry_after[number] = now + 1


def advance_rooms(room_map, retry_after, now, executor=None, pending=None):
    for number,room in room_map.items():
        if executor is None:
            advance_one(number,room,retry_after,now)
        elif number not in pending or pending[number].done():
            pending[number] = executor.submit(advance_one,number,room,retry_after,now)


class DrainingServer(ThreadingHTTPServer):
    daemon_threads = False
    tls_context = None

    def finish_request(self, request, client_address):
        if self.tls_context:
            # Select the protocol in the request worker so the accept loop stays free.
            request.settimeout(10)
            if request.recv(1,socket.MSG_PEEK) == bytes([22]):
                with self.tls_context.wrap_socket(request,server_side=True) as secured:
                    return super().finish_request(secured,client_address)
        return super().finish_request(request,client_address)


def admin_tls(cert,key):
    if not cert and not key:
        return None
    if not cert or not key:
        raise ValueError('Configure both the admin TLS certificate and its private key')
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(cert,key)
    return context


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--checkpoint', type=Path, required=False)
    parser.add_argument('--port', type=int, default=8773)
    parser.add_argument('--resume', action='store_true')
    parser.add_argument('--tls-cert',default=os.environ.get('BACCARAT_TLS_CERT'))
    parser.add_argument('--tls-key',default=os.environ.get('BACCARAT_TLS_KEY'))
    args = parser.parse_args()
    log_dir = Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'BaccaratHall'
    log_dir.mkdir(exist_ok=True)
    cert_dir = log_dir / 'admin-tls'
    if not args.tls_cert and not args.tls_key and cert_dir.exists():
        args.tls_cert = cert_dir / 'server.pem'
        args.tls_key = cert_dir / 'server.key'
    tls_context = admin_tls(args.tls_cert,args.tls_key)
    audit.setLevel(logging.INFO)
    audit.addHandler(RotatingFileHandler(log_dir / f'moves-{args.port}.jsonl', maxBytes=4000000, backupCount=3))
    path = args.checkpoint
    if args.resume and not path:
        parser.error('--resume requires --checkpoint')
    with DrainingServer(('192.168.88.176',args.port),Hall) as server:
        server.tls_context = tls_context
        if path and path.exists() and not args.resume:
            parser.error('Existing checkpoint requires explicit --resume')
        inventory = stock['Inventory'](log_dir)
        if args.resume:
            restore_rooms(path,inventory)
        elif path:
            save_rooms(path)
        if inventory.snapshot()['balance'] is None:
            inventory.configure(dict(balance=2000,floor=1000,revision=0))
        if retire_anonymous(rooms,inventory) and path:
            save_rooms(path)
        restore_reservations(rooms,inventory)
        for room in rooms.values():
            cache_room(room)
        fill_pool()
        stop = threading.Event()
        def tick():
            retry_after = {}
            next_move = 0
            with ThreadPoolExecutor(max_workers=8) as executor:
                pending = {}
                while not stop.is_set():
                    if time.monotonic() >= next_move:
                        try:
                            move_seats()
                        except Exception:
                            audit.exception("Robot movement failed")
                        next_move = time.monotonic()+.25
                    advance_rooms(rooms,retry_after,time.monotonic(),executor,pending)
                    stop.wait(.08)
        worker = threading.Thread(target=tick, daemon=True)
        worker.start()
        try:
            if hasattr(signal, 'SIGBREAK'):
                # Windows launchers can inherit an ignored Ctrl+C.
                signal.signal(signal.SIGBREAK, signal.default_int_handler)
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
            stop.set()
            worker.join()
            if path:
                save_rooms(path)
