"""Loopback service for the overseas 900000001 / B002 company-wallet pilot."""
import base64
import copy
import hashlib
import json
import logging
import os
import re
import secrets
import sqlite3
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from runpy import run_path
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

import company_table as ledger
from hall_wallet import Wallet
from hall_tables import Tables

ORIGIN='https://h5.example.invalid'
HALL_ORIGINS={ORIGIN,'https://cn.example.invalid','https://backup.example.invalid'}
WALLET='https://wallet.example.invalid/B002Settle.ashx'
game=run_path(str(Path(__file__).with_name('baccarat-hall.py')))
core=game['engine']
table=core['Table'](minimum=10,maximum=10000)
db=sqlite3.connect(os.environ['B002_INVENTORY_URI'],uri=True,check_same_thread=False)
db.row_factory=sqlite3.Row
ledger.install(db)
ledger.restore(db,table,core['CUT_CARD'],time.monotonic)
viewers={}

# One eligible company order per table; only the game engine uses this seat.
# Company debits, payouts and signed receipts remain in the original-order ledger.
SEAT='company-pilot'

def bind_seat(row,now):
    if not row or not row['stake'] or row['round_key']!=f'{table.session}/{table.round}':
        return False
    table.players[SEAT]={'seen':now,'balance':0}
    table.stakes[SEAT]={row['market']:row['stake']//100}
    return True

bind_seat(db.execute("SELECT * FROM b002_company_sessions WHERE stake>0 AND receipt IS NULL").fetchone(),time.monotonic())

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args):return None


def send(raw,token=None):
    sig=subprocess.run(['openssl','dgst','-sha256','-sign',
                        str(Path(os.environ['CREDENTIALS_DIRECTORY'])/'receipt.pem')],
                       input=raw,stdout=subprocess.PIPE,check=True).stdout
    headers={'Content-Type':'application/json','X-B002-Signature':base64.b64encode(sig).decode()}
    if token:headers['Token']=token
    with build_opener(NoRedirect()).open(Request(WALLET,data=raw,headers=headers),timeout=9) as response:
        return json.load(response)


hall_db=sqlite3.connect(os.environ['B002_INVENTORY_URI'],uri=True,check_same_thread=False,timeout=8)
hall_db.row_factory=sqlite3.Row
hall=Tables(hall_db,game)
hall_wallet=Wallet(hall,send)

def hall_clock():
    while True:
        try:hall.advance()
        except Exception:logging.exception('海外牌桌结算待核对')
        time.sleep(.2)

def read_order(ref):
    return db.execute('SELECT * FROM b002_company_sessions WHERE ref=?',(ref,)).fetchone()


def credit(ref,raw):
    reply=send(raw.encode())
    with table.lock:ledger.acknowledge(db,ref,reply)
    return reply


def wallet(action,body):
    token=body.get('token')
    if body.get('member')!='900000001' or not isinstance(token,str) or not re.fullmatch(r'[!-~]{1,1024}',token):
        raise PermissionError()
    ref=body.get('ref','')
    if action!='state' and not re.fullmatch(r'BH[0-9a-f]{30}',ref):raise ValueError('原单号无效')
    op='state' if action=='release' else action
    payload=dict(version=1,ledger='company',member='900000001',region='overseas',table='B002',op=op,
                 ref=ref,previous=body.get('previous',''),tokenDigest=hashlib.sha256(token.encode()).hexdigest())
    # Reconcile a lost final ACK before a fresh hold is allowed.
    if op=='open':
        with table.lock:
            old=db.execute('SELECT ref,receipt FROM b002_company_sessions WHERE company_ack IS NULL').fetchone()
        if old and old['receipt']:
            verified=send(json.dumps(dict(payload,op='state'),separators=(',',':')).encode(),token)
            if verified.get('member')!='900000001' or old['ref'] not in (verified.get('active'),verified.get('latest')):
                raise ValueError('上一张原单需核对')
            credit(old['ref'],old['receipt'])
    state=send(json.dumps(payload,separators=(',',':')).encode(),token)
    if state.get('member')!='900000001':raise PermissionError()
    with table.lock:
        if action=='release':
            if ref not in (state.get('active'),state.get('latest')):raise ValueError('原单与公司状态不符')
            if state.get('active')==ref:ledger.attach(db,state)
            raw=ledger.seal(db,ref,table,core)
        elif state.get('active'):
            active=ledger.attach(db,state)
            now=time.monotonic()
            for k in list(viewers):
                if viewers[k][1]<now or viewers[k][0]!=active:del viewers[k]
            key=secrets.token_urlsafe(32)
            viewers[key]=(active,now+1800)
            state.update(viewer=key)
    if action=='release':
        reply=credit(ref,raw)
        state.update(balance=reply['availableMinor'],active='',latest=ref)
    return state


def view(body):
    with table.lock:
        session=viewers.get(body.get('key',''))
        now=time.monotonic()
        if not session or session[1]<now:raise PermissionError()
        ref=session[0]
        row=read_order(ref)
        if not row or row['company_ack']:raise ValueError('原单已结算')
        if body.get('screen')=='hall':
            return dict(phase=table.phase,remaining=max(0,int((table.deadline-now)*1000)),
                        history=list(table.history),revision=f'{table.session}-{table.round}-{len(table.history)}',
                        limits=[table.minimum,table.maximum],online=1,botSeats=0)
        if body.get('number')!=2:raise ValueError('本次只开放 B002')
        if body.get('screen')=='bet':
            ledger.reserve(db,ref,table,body,game['table_record'],game['stock']['liability'],time.monotonic)
            row=read_order(ref)
            bind_seat(row,now)
        elif body.get('screen') not in ('desk','done'):raise ValueError('请求无效')
        seated=row['stake'] and row['round_key']==f'{table.session}/{table.round}' and SEAT in table.stakes
        if body.get('screen')=='done':
            if (not seated or body.get('round')!=table.round or body.get('phase')!=table.phase
                    or not table.can_squeeze(SEAT) or now>=table.deadline):
                raise ValueError('当前没有可完成的咪牌回合')
            table.mark_done(SEAT)
        display=copy.copy(table)
        display.players=dict(table.players,observer={'seen':now,'balance':0})
        state=display.snapshot(SEAT if seated else 'observer',now)
        receipt=json.loads(row['receipt']) if row['receipt'] else {}
        state['balance']=(row['held']-row['stake']+receipt.get('payout',0))/100
        if row['round_key']==f'{table.session}/{table.round}' and row['stake']:
            state['confirmed']={row['market']:row['stake']//100}
            if receipt:state['net']=(receipt['payout']-row['stake'])/100
        return dict(state=state)


def clock():
    while True:
        with table.lock:
            try:
                if table.phase=='result':
                    pending=db.execute('SELECT ref FROM b002_company_sessions WHERE stake>0 AND receipt IS NULL').fetchone()
                    if pending:ledger.seal(db,pending[0],table,core)
                table.advance(time.monotonic())
            except Exception:logging.exception('B002 round pending')
        time.sleep(.2)


class Api(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def respond(self,status,value):
        data=json.dumps(value,separators=(',',':'),ensure_ascii=False).encode()
        self.send_response(status)
        origin=self.headers.get('Origin')
        if origin in HALL_ORIGINS:self.send_header('Access-Control-Allow-Origin',origin)
        self.send_header('Vary','Origin')
        self.send_header('Access-Control-Allow-Headers','Content-Type')
        self.send_header('Access-Control-Allow-Methods','POST, OPTIONS')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Type','application/json; charset=utf-8')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_OPTIONS(self):self.respond(200,{})
    def do_POST(self):
        if self.headers.get('Origin') not in HALL_ORIGINS:return self.respond(403,{})
        try:
            size=int(self.headers.get('Content-Length','0'))
            if not 0<size<=12288:return self.respond(400,{})
            body=json.loads(self.rfile.read(size))
            if not isinstance(body,dict):return self.respond(400,{})
            if self.headers.get('Origin')!=ORIGIN and body.get('version')!=2:return self.respond(403,{})
            action=body.get('action')
            if action not in ('state','open','view','release'):return self.respond(400,{})
            if body.get('version')==2:
                # Wallet validates authenticated membership for each action.
                result=hall_wallet.handle(body)
            else:result=view(body) if action=='view' else wallet(action,body)
        except HTTPError as e:
            return self.respond(e.code if e.code in (400,403,409) else 503,{'error':'公司原单状态待核对'})
        except PermissionError:return self.respond(403,{})
        except (ValueError,TypeError) as e:return self.respond(409,{'error':str(e)})
        except Exception:
            logging.exception('B002 operation pending')
            return self.respond(503,{'error':'等待原单回执，请按原单重试'})
        self.respond(200,result)


if __name__=='__main__':
    threading.Thread(target=hall_clock,daemon=True).start()
    threading.Thread(target=clock,daemon=True).start()
    ThreadingHTTPServer(('127.0.0.1',18781),Api).serve_forever()
