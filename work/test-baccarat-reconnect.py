"""Check navigation, concurrent confirmations and cookie continuity without a listener."""
import json
import socket
import ssl
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPResponse
from http.cookies import SimpleCookie
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from threading import Barrier, Thread


def check(folder):
    h = run_path(str(Path(__file__).with_name('baccarat-hall.py')))
    pool = h['stock']['Inventory'](folder)
    h['SharedTable'].bet.__globals__['inventory'] = pool
    pool.configure(dict(balance=2000,floor=1000,revision=0))
    server = object.__new__(h['DrainingServer'])
    server.RequestHandlerClass = h['Hall']
    server.server_address=('127.0.0.1',8777)
    crt,pem,client_tls=run_path(str(Path(__file__).with_name('test-baccarat-admin.py')))['test_certificate'](folder)
    server.tls_context=h['admin_tls'](crt,pem)
    tables = [h['rooms'][n].table for n in (1,108)]
    for t in tables:
        t.advance(t.deadline)
        t.shoe = ['4♠']*20

    def call(path,cookies='',body=None,admin=False):
        left,right = socket.socketpair()
        def handle():
            with left:
                server.finish_request(left,('127.0.0.1',0))
        thread = Thread(target=handle)
        thread.start()
        with client_tls.wrap_socket(right,server_hostname='127.0.0.1') as right:
            auth='Authorization: Bearer '+pool.key+'\r\n' if admin else ''
            data = json.dumps(body).encode() if body is not None else b''
            right.sendall((f'{"POST" if body is not None else "GET"} {path} HTTP/1.0\r\n'
                           f'{auth}Content-Type: application/json\r\nCookie: {cookies}\r\nContent-Length: {len(data)}\r\n\r\n').encode()+data)
            response = HTTPResponse(right)
            response.begin()
            raw = response.read()
            thread.join()
            return response.status,response.headers,json.loads(raw) if response.headers['Content-Type']=='application/json' else None

    def identity(name,create=True):
        creds=dict(name=name,password='isolated-points-test')
        if create:
            assert call('/admin/inventory/accounts',body=creds,admin=True)[2]['balance']==0
        status,headers,_=call('/account/login',body=creds)
        cookie=SimpleCookie(headers['Set-Cookie'])['baccarat_session']
        assert status==200 and cookie['httponly'] and cookie['secure']
        return 'baccarat_session='+cookie.value

    assert call('/')[0]==303 and call('/B001/api/state','baccarat_client=legacy')[0]==401
    assert call('/B001/api/bet','baccarat_client=legacy',dict(round=1,bets={'B':1000}))[0]==401
    client,observer=identity('tester'),identity('observer')
    again=identity('tester',False)
    assert call('/account/me',client)[2]['balance']==0
    assert call('/B001/api/bet',client,dict(round=tables[0].round,bets={'B':1000}))[0]==409
    credit=dict(name='tester',amount=88800,order='isolated-order-1')
    with ThreadPoolExecutor(4) as jobs:
        receipts=list(jobs.map(lambda _: call('/admin/inventory/credits',body=credit,admin=True),range(4)))
    assert all(r[0]==200 and r[2]['balance_after']==88800 for r in receipts)
    assert call('/admin/inventory/orders/isolated-order-1',admin=True)[2]==receipts[0][2]
    assert call('/admin/inventory/credits',body={**credit,'amount':1000},admin=True)[0]==409
    assert call('/admin/inventory/accounts/balance?name=tester',admin=True)[2]['balance']==88800
    assert call('/account/me',observer)[2]['balance']==0
    paths = ['/B001/','/B108/']
    for path in paths:
        status,_,data = call(path+'api/state',client)
        assert status==200 and data['state']['balance']==88800
    start = Barrier(2)
    def confirm(i):
        start.wait()
        return call(paths[i]+'api/bet',(client,again)[i],dict(round=tables[i].round,bets={'B':1000}))
    with ThreadPoolExecutor(2) as workers:
        replies=list(workers.map(confirm,(0,1)))
    winner=next(i for i,reply in enumerate(replies) if reply[0]==200)
    target,other=paths[winner],paths[1-winner]
    assert replies[1-winner][0]==409 and replies[1-winner][2]['resume']==target
    assert call('/',again)[1]['Location']==target
    assert call('/account/logout',again,{})[0]==409
    for entry in ('/', '/?return=table',other):
        status,headers,_=call(entry,client)
        assert status==303 and headers['Location']==target
    assert call('/status?v=',client)[2]=={'resume':target}
    assert call(other+'api/state',client)[2]=={'resume':target}
    assert call(other,observer)[0]==200 and call('/',observer)[0]==200
    assert call(target+'api/state',client)[2]['state']['balance']==87800
    t=tables[winner]
    while t.phase!='banker':
        t.advance(t.deadline)
    original=dict(round=t.round,bets={'B':1000})
    seq=t.journal_seq
    status,_,receipt=call(target+'api/bet',again,original)
    assert status==200 and receipt['state']['confirmed']==original['bets']
    assert receipt['state']['balance']==87800 and t.journal_seq==seq
    assert call(target+'api/bet',again,{**original,'bets':{'P':1000}})[0]==409
    assert call(target+'api/bet',observer,original)[0]==409
    state=call(target+'api/state',client)[2]['state']
    assert state['canSqueeze'] and len(state['squeeze'])==2
    assert call(target+'api/done',client,dict(round=t.round,phase=t.phase))[0]==200
    while t.phase!='result':
        t.advance(t.deadline)
    assert call('/',client)[0]==call(other,client)[0]==200
    assert call(target+'api/state',client)[2]['state']['balance']==88800
    assert call(target+'api/bet',again,original)[0]==200
    t.advance(t.deadline)
    assert call(target+'api/bet',again,original)[0]==409

    assert call(other+'api/state',again)[2]['state']['balance']==88800
    assert call('/account/logout',client,{})[0]==200
    assert call('/account/me',client)[0]==401 and call('/account/me',again)[0]==200
    assert call('/admin/inventory/credits',body=credit)[0]==403
    pool.db.close()


if __name__=='__main__':
    with TemporaryDirectory() as folder:
        check(Path(folder))
    print('PASS: persistent identity, direct links, other tabs, simultaneous bets, '
          'spectator isolation, squeeze, settlement and account-only wallets.')
