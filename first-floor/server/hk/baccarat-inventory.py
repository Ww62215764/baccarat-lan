"""Shared liability and settlement ledger for the LAN test-points tables."""
import json
import hashlib
import hmac
import re
import time
import secrets
import sqlite3
import threading
from collections import Counter
from contextlib import contextmanager


def liability(bets):
    # Both pairs can pay in the same hand. Include returned stakes in each outcome.
    pairs = 12 * (bets['BP'] + bets['PP'])
    largest_return = max(2*bets['P'], 2*bets['B'], bets['P']+bets['B']+9*bets['T'],
                         3*bets['B']//2 + 21*bets['S6'])
    return max(0, pairs + largest_return - sum(bets.values()))


class Inventory:
    def __init__(self, folder):
        self.lock = threading.RLock()
        self.password_slots = threading.BoundedSemaphore(4)
        self.db = sqlite3.connect(str(folder/'inventory.sqlite'), check_same_thread=False)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS pool(balance INTEGER, floor INTEGER, revision INTEGER);
            INSERT INTO pool SELECT NULL,0,0 WHERE NOT EXISTS(SELECT 1 FROM pool);
            CREATE TABLE IF NOT EXISTS room_journal(session TEXT PRIMARY KEY, state TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS ledger(id TEXT PRIMARY KEY, delta INTEGER, created TEXT DEFAULT CURRENT_TIMESTAMP);
            CREATE TABLE IF NOT EXISTS wallet_seats(seat TEXT PRIMARY KEY, owner TEXT NOT NULL, net INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL COLLATE NOCASE,
                salt BLOB NOT NULL, password BLOB NOT NULL, funded INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE IF NOT EXISTS credit_orders(ref TEXT PRIMARY KEY, owner TEXT NOT NULL,
                amount INTEGER NOT NULL, balance_after INTEGER NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP);
            CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS login_sessions(digest TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS wallet_owner ON wallet_seats(owner);
            CREATE TABLE IF NOT EXISTS inventory_events(
                seq INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, kind TEXT NOT NULL,
                created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, room INTEGER, shoe INTEGER, round_no INTEGER, shoe_hand INTEGER,
                delta INTEGER NOT NULL, balance_before INTEGER, balance_after INTEGER,
                floor_before INTEGER, floor_after INTEGER, detail TEXT);
            INSERT OR IGNORE INTO inventory_events(ref,kind,created,round_no,delta)
                SELECT 'settle/'||id,'legacy',created,CAST(substr(id,instr(id,'/')+1) AS INTEGER),delta FROM ledger;
        """)
        if 'shoe_hand' not in {row[1] for row in self.db.execute('PRAGMA table_info(inventory_events)')}:
            self.db.execute('ALTER TABLE inventory_events ADD COLUMN shoe_hand INTEGER')
        key = folder/'inventory-admin-key.txt'
        if not key.exists():
            with key.open('x',encoding='utf8') as out:
                out.write(secrets.token_urlsafe(24))
        self.key = key.read_text(encoding='utf8').strip()
        self.reserved = {}
        self.owners = dict(self.db.execute('SELECT seat,owner FROM wallet_seats'))
        self.sessions = {k:(a,e) for k,a,e in self.db.execute('SELECT digest,account,expires FROM login_sessions WHERE expires>?',(int(time.time()),))}

    def create_account(self,name,password):
        if not isinstance(name,str) or not re.fullmatch(r'[A-Za-z0-9_.-]{3,40}',name):
            raise ValueError('账号名须为 3–40 个字母、数字或 . _ -')
        if not isinstance(password,str) or not 8<=len(password)<=128:
            raise ValueError('密码须为 8–128 个字符')
        salt = secrets.token_bytes(16)
        verifier = hashlib.scrypt(password.encode(),salt=salt,n=16384,r=8,p=1)
        with self.lock,self.transaction():
            if self.db.execute('SELECT 1 FROM accounts WHERE name=?',(name,)).fetchone():
                raise ValueError('账号名已使用')
            self.db.execute('INSERT INTO accounts(id,name,salt,password) VALUES(?,?,?,?)',(secrets.token_hex(24),name,salt,verifier))
        return dict(name=name,balance=0)

    def account_info(self,owner):
        with self.lock:
            name,balance=self.db.execute('SELECT name,funded+(SELECT COALESCE(SUM(net),0) FROM wallet_seats WHERE owner=?) '
                                         'FROM accounts WHERE id=?',(owner,owner)).fetchone()
        return dict(name=name,balance=balance)

    def credit_order(self,ref):
        row=self.db.execute('SELECT name,amount,balance_after FROM credit_orders JOIN accounts ON accounts.id=credit_orders.owner WHERE ref=?',(ref,)).fetchone()
        return dict(order=ref,name=row[0],amount=row[1],balance_after=row[2],status='posted') if row else None

    def credit(self,name,amount,ref):
        if not isinstance(name,str) or type(amount) is not int or not 1<=amount<=10**12:
            raise ValueError('请提供账号和正整数积分，单笔最高一万亿')
        if not isinstance(ref,str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,64}',ref):
            raise ValueError('订单号须为 8–64 位字母、数字、下划线或短横线')
        with self.lock,self.transaction():
            existing=self.credit_order(ref)
            if existing:
                if existing['name'].lower()!=name.lower() or existing['amount']!=amount:
                    raise ValueError('此订单号已用于另一笔加分')
                return existing
            row=self.db.execute('SELECT id,funded FROM accounts WHERE name=?',(name,)).fetchone()
            if not row or row[1]+amount>10**12:
                raise ValueError('账号不存在或累计加分超限')
            self.db.execute('UPDATE accounts SET funded=funded+? WHERE id=?',(amount,row[0]))
            balance=self.account_info(row[0])['balance']
            self.db.execute('INSERT INTO credit_orders(ref,owner,amount,balance_after) VALUES(?,?,?,?)',(ref,row[0],amount,balance))
            return self.credit_order(ref)

    def login(self,name,password):
        if not isinstance(name,str) or not isinstance(password,str) or len(name)>40 or len(password)>128:
            raise ValueError('账号或密码错误')
        with self.lock:
            row = self.db.execute('SELECT id,salt,password FROM accounts WHERE name=?',(name,)).fetchone()
        if not self.password_slots.acquire(blocking=False):
            raise BlockingIOError('登录繁忙，请重试')
        try:
            actual = hashlib.scrypt(password.encode(),salt=row[1] if row else bytes(16),n=16384,r=8,p=1)
        finally:
            self.password_slots.release()
        if not row or not hmac.compare_digest(actual,row[2]):
            raise ValueError('账号或密码错误')
        return row[0]

    def issue_session(self, account):
        key = secrets.token_urlsafe(32)
        digest=hashlib.sha256(key.encode()).hexdigest()
        now=int(time.time()); expires=now+30*86400
        with self.lock:
            with self.transaction():
                self.db.execute('DELETE FROM login_sessions WHERE expires<=?',(now,))
                self.db.execute('INSERT INTO login_sessions VALUES(?,?,?)',(digest,account,expires))
            self.sessions={k:v for k,v in self.sessions.items() if v[1]>now}
            self.sessions[digest]=(account,expires)
        return key

    def session_account(self,key):
        if not key or len(key)!=43:
            return None
        entry=self.sessions.get(hashlib.sha256(key.encode()).hexdigest())
        return entry[0] if entry and entry[1]>time.time() else None

    def logout(self,key):
        digest=hashlib.sha256(key.encode()).hexdigest()
        with self.lock:
            with self.transaction():
                self.db.execute('DELETE FROM login_sessions WHERE digest=?',(digest,))
            self.sessions.pop(digest,None)

    @staticmethod
    def seat_key(table, token):
        return hashlib.sha256((table.session+'/'+token).encode()).hexdigest()

    def link_seat(self, table, token, owner):
        seat = self.seat_key(table, token)
        with self.lock:
            if seat not in self.owners:
                with self.transaction():
                    self.db.execute('INSERT INTO wallet_seats VALUES(?,?,?)',
                                    (seat,owner,self.contribution(table,token)))
                self.owners[seat] = owner
            return self.owners[seat] == owner

    def wallet_balance(self, table, token):
        owner = self.owners.get(self.seat_key(table, token))
        if owner is None:
            return table.players[token]['balance']
        return self.account_info(owner)['balance']

    @staticmethod
    def contribution(table,token):
        player = table.players[token]
        return player['balance']-player.get('opening_balance',88800)

    def record_seat(self, table, token):
        seat = self.seat_key(table,token)
        if seat in self.owners:
            self.db.execute('UPDATE wallet_seats SET net=? WHERE seat=?',(self.contribution(table,token),seat))

    def round_event(self, table, kind, delta, balance, floor):
        entries = []
        for token,bets in table.stakes.items():
            if table.players[token].get('bot'):
                continue
            stake = sum(bets.values())
            paid = stake if kind=='refund' else table.payout(bets)
            seat = self.seat_key(table,token)
            owner = self.owners.get(seat)
            account = self.db.execute('SELECT name FROM accounts WHERE id=?',(owner,)).fetchone() if owner else None
            entries.append(dict(player=account[0] if account else seat[:12],bets=bets,stake=stake,paid=paid,net=paid-stake))
        self.db.execute('''INSERT INTO inventory_events
            (ref,kind,room,shoe,round_no,shoe_hand,delta,balance_before,balance_after,floor_before,floor_after,detail)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''',(f'{kind}/{table.session}/{table.round}',kind,getattr(table,'number',None),
            table.shoe_number,table.round,table.shoe_hand,delta,balance,balance+delta,floor,floor,json.dumps(entries)))

    def history(self, before=None):
        with self.lock:
            cur = self.db.execute('''SELECT seq,kind,created,room,shoe,round_no,shoe_hand,delta,balance_before,balance_after,
                floor_before,floor_after,detail FROM inventory_events WHERE (? IS NULL OR seq<?)
                ORDER BY seq DESC LIMIT 31''',(before,before))
            columns = [c[0] for c in cur.description]
            rows = [dict(zip(columns,r)) for r in cur]
            for row in rows:
                row['detail'] = json.loads(row['detail'] or '[]')
            return dict(rows=rows[:30],before=rows[29]['seq'] if len(rows)>30 else None)

    @contextmanager
    def transaction(self):
        try:
            yield
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise

    def snapshot(self):
        with self.lock:
            balance,floor,rev = self.db.execute('SELECT * FROM pool').fetchone()
            reserved = sum(self.reserved.values())
            return dict(balance=balance, floor=floor, revision=rev, reserved=reserved,
                        available=None if balance is None else balance-floor-reserved)

    def configure(self, data):
        with self.lock, self.transaction():
            s = self.snapshot()
            if data.get('revision') != s['revision']:
                raise ValueError('库存已变化，请核对最新数值后保存。')
            balance, floor = data.get('balance'), data.get('floor')
            if any(type(x) is not int or not 0 <= x <= 10**12 for x in (balance,floor)):
                raise ValueError('请输入 0 至 1 万亿之间的整数积分。')
            if balance < floor+s['reserved']:
                raise ValueError('当前库存须覆盖保底水位和未结赔付预留。')
            self.db.execute('UPDATE pool SET balance=?, floor=?, revision=revision+1',(balance,floor))
            self.db.execute('''INSERT INTO inventory_events
                (ref,kind,delta,balance_before,balance_after,floor_before,floor_after) VALUES(?,?,?,?,?,?,?)''',
                ('config/'+str(s['revision']+1),'config',balance-(s['balance'] or 0),s['balance'],balance,s['floor'],floor))
            return self.snapshot()

    def account(self, table):
        with self.lock:
            with self.transaction():
                delta = sum(sum(b.values())-table.payout(b) for k,b in table.stakes.items()
                            if not table.players[k].get('bot'))
                key = f'{table.session}/{table.round}'
                if any(not table.players[k].get('bot') for k in table.stakes):
                    added = self.db.execute('INSERT OR IGNORE INTO ledger(id,delta) VALUES(?,?)',(key,delta))
                    if added.rowcount:
                        balance,floor = self.db.execute('SELECT balance,floor FROM pool').fetchone()
                        self.round_event(table,'settle',delta,balance,floor)
                        for token in table.stakes:
                            self.record_seat(table,token)
                        self.db.execute('UPDATE pool SET balance=balance+?,revision=revision+1',(delta,))
                sequence = table.persist() if hasattr(table,'persist') else None
            if sequence is not None:
                table.journal_seq = sequence
            self.reserved.pop(table.session,None)


def human_bets(table):
    total = Counter()
    for key, bets in table.stakes.items():
        if not table.players[key].get('bot'):
            total.update(bets)
    return total
