"""Offline acceptance checks for shared-table payouts and durable settlement."""
import os
import subprocess
import sqlite3
from types import SimpleNamespace
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory

H = run_path(str(Path(__file__).with_name('baccarat-hall.py')))
T = H['SharedTable']
G = T.bet.__globals__


def setup(folder, balance=1000000):
    pool = H['stock']['Inventory'](Path(folder))
    G['inventory'] = pool
    if pool.snapshot()['balance'] is None:
        pool.configure(dict(balance=balance, floor=1000, revision=0))
    return pool


def game(cards, minimum=100):
    t = T(minimum=minimum, maximum=1000000)
    t.start_round(t.clock())
    who = t.visit(None,t.clock())
    t.shoe = list(reversed([r+'♠' for r in cards.split()]))
    return t,who


def bet(t,k,b):
    return t.bet(k,dict(round=t.round,bets=b))


def finish(t):
    while t.phase != 'result':
        t.advance(t.deadline)
    t.settle(t.clock())


def payouts(folder):
    pool = setup(folder)
    cases = [
        ('P','5 2 4 2',1000),('B','2 5 2 4',1000),('B','3 3 2 3 10',500),
        ('P','4 3 3 4',0),('B','4 3 3 4',0),('T','4 3 3 4',8000),
        ('PP','4 2 4 3',11000),('BP','5 3 4 3',11000),
        ('S6','3 3 2 3 10',12000),('S6','2 A 3 2 10 3',20000),
        ('S6','4 3 3 3',-1000),('S6','2 3 4 3',-1000),
        ({'S6':1000,'B':1000},'2 A 3 2 10 3',20500),
        ({'BP':1000,'PP':1000},'4 3 4 3',22000),
        ('P','2 5 2 4',-1000),('B','5 2 4 2',-1000),('T','2 5 2 4',-1000),
        ('PP','5 3 4 3',-1000),('BP','4 2 4 3',-1000)]
    for key,cards,net in cases:
        t,k=game(cards);bets={key:1000} if isinstance(key,str) else key
        wallet=t.players[k]['balance']; initial=pool.snapshot()['balance']
        assert bet(t,k,bets) is None and bet(t,k,bets) is None
        assert t.players[k]['balance']==wallet-sum(bets.values())
        finish(t)
        assert t.players[k]['balance']==wallet+net,(key,t.out,net)
        assert pool.snapshot()['balance']==initial-net and len(t.history)==1
        assert pool.db.execute('select delta from ledger where id=?',(f'{t.session}/{t.round}',)).fetchall()==[(-net,)]
    print('payouts',len(cases))
    for n in (2,1,36,108):
        lo,hi=H['limits_for'](n)
        for amount,ok in ((lo,True),(hi,True),(lo-1,False),(hi+lo,False)):
            t,k=game('2 5 2 4',lo);t.maximum=hi;t.players[k]['balance']=hi*2
            assert (bet(t,k,{'B':amount}) is None)==ok
            assert t.players[k]['balance']==hi*2-(amount if ok else 0)
    pool.db.close()


def concurrent(folder):
    pool=setup(folder,2000)
    tables=[game('2 5 2 4 3 7 8 9 4 10') for _ in range(2)]
    from threading import Barrier
    sync=Barrier(2)
    def play(pair):
        t,k=pair;sync.wait();assert not bet(t,k,{'B':1000})
        sync.wait();t.advance(t.deadline);sync.wait();finish(t)
        return t.players[k]['balance']-88800
    with ThreadPoolExecutor(2) as e: net=list(e.map(play,tables))
    assert pool.snapshot()['balance']==2000-sum(net)>=1000
    assert pool.snapshot()['reserved']==0 and pool.db.execute('select count(*) from ledger').fetchone()==(2,)
    print('concurrent',net)
    pool.db.close()


def mixed_bets(folder):
    pool=setup(folder)
    t,first=game('4 3 4 3')
    second=t.visit(None,t.clock())
    t.players['robot']=dict(bot=True,balance=88800,seen=t.clock(),stay=1,planned=t.round)
    orders=[(first,{'P':1000,'PP':1000}),(second,{'B':2000} ),('robot',{'BP':1000})]
    def confirm(order):
        with t.lock:
            assert not bet(t,*order)
    with ThreadPoolExecutor(3) as workers:
        list(workers.map(confirm,orders))
    finish(t)
    assert [t.players[k]['balance']-88800 for k,_ in orders]==[12000,-2000,11000]
    assert pool.db.execute('select delta from ledger').fetchall()==[(-10000,)]
    assert len(t.history)==1 and pool.snapshot()['reserved']==0
    pool.db.close()
    print('concurrent humans and robot pair excluded')


def boundaries(folder):
    pool=setup(folder,2000)
    t,k=game('2 5 2 4')
    t.shoe.append(H['engine']['CUT_CARD'])
    assert not bet(t,k,{'B':1000})
    t.advance(t.deadline)
    assert not bet(t,k,{'B':1000}) and pool.snapshot()['available']==0
    assert bet(t,k,{'P':1000})
    finish(t)
    assert pool.snapshot()['balance']==1000 and t.tail
    shoe=t.shoe_number
    t.advance(t.deadline)
    assert t.phase=='shoePrep' and t.shoe_number==shoe+1 and not t.history
    new_shoe,regular=t,k
    t,k=game('4 4 4 4 4 4 4 4')
    t.history.append(dict(result='P'))
    old_shoe = t.shoe.copy()
    number = t.shoe_number
    assert not bet(t,k,{'PP':1000})
    t.advance(t.deadline)
    assert t.players[k]['balance']==88800 and t.phase=='betting' and t.history==[dict(result='P')]
    assert t.shoe_number==number and t.shoe==old_shoe
    assert pool.snapshot()['balance']==1000 and pool.snapshot()['reserved']==0
    assert pool.db.execute('select count(*) from ledger').fetchone()==(1,)
    refund=pool.history()['rows'][0]
    assert refund['kind']=='refund' and refund['shoe_hand']==2
    new_shoe.advance(new_shoe.deadline)
    new_shoe.shoe=['4♠']*20
    assert not bet(new_shoe,regular,{'B':1000})
    finish(new_shoe)
    recorded=pool.history()['rows'][0]
    view=new_shoe.snapshot(regular,new_shoe.since)
    assert recorded['shoe']==view['shoe']==2 and recorded['shoe_hand']==view['shoeHand']==1
    assert recorded['round_no']==new_shoe.round>1
    print('floor, late confirmation, cut card and refund ok')
    pool.db.close()


def write_failure(folder):
    pool=setup(folder,3000)
    t,k=game('2 5 2 4')
    pool.db.execute('pragma query_only=on')
    try:
        bet(t,k,{'B':1000})
    except sqlite3.OperationalError:
        pass
    else:
        raise AssertionError('write failure not reached')
    assert t.players[k]['balance']==88800 and not t.stakes
    assert pool.db.execute('select count(*) from room_journal').fetchone()==(0,)
    pool.db.execute('pragma query_only=off')
    assert not bet(t,k,{'B':1000}) and not bet(t,k,{'B':1000})
    assert t.players[k]['balance']==87800
    other,viewer=game('4 2 4 3')
    assert not bet(other,viewer,{'P':100})
    for table in (t,other):
        while table.phase!='banker':
            table.advance(table.deadline)
    # Fail COMMIT, after the ledger and journal INSERTs have both succeeded.
    pool.db.executescript("""
        PRAGMA foreign_keys=ON;
        CREATE TABLE required(id TEXT PRIMARY KEY);
        CREATE TABLE check_commit(id TEXT REFERENCES required(id) DEFERRABLE INITIALLY DEFERRED);
    """)
    pool.db.execute('CREATE TEMP TABLE failed_session(id TEXT)')
    pool.db.execute('INSERT INTO failed_session VALUES(?)',(t.session,))
    pool.db.execute("""CREATE TEMP TRIGGER reject_commit AFTER INSERT ON room_journal
        WHEN NEW.session IN (SELECT id FROM failed_session)
        BEGIN INSERT INTO check_commit VALUES(NEW.session); END""")
    pool.db.commit()
    retry={}
    room_map={1:SimpleNamespace(table=t),2:SimpleNamespace(table=other)}
    now=max(t.deadline,other.deadline)
    H['advance_rooms'](room_map,retry,now)
    assert 1 in retry and 2 not in retry
    assert t.phase=='banker' and not t.history and t.players[k]['balance']==87800
    assert pool.reserved=={t.session:1000}
    assert other.phase=='result' and other.players[viewer]['balance']==88900
    assert pool.db.execute('select delta from ledger').fetchall()==[(-100,)]
    H['advance_rooms'](room_map,retry,now+1.1)
    assert not t.history and len(other.history)==1
    pool.db.execute('DROP TRIGGER reject_commit')
    H['advance_rooms'](room_map,retry,now+2.2)
    t.settle(now+3)
    assert not retry and t.players[k]['balance']==89800 and len(t.history)==1
    assert pool.snapshot()['balance']==1900 and pool.snapshot()['reserved']==0
    assert pool.db.execute('select delta from ledger order by rowid').fetchall()==[(-100,),(-1000,)]
    pool.db.close()
    print('write refusal, commit failure, two retries, other room settlement passed')


def crash_worker(folder,point):
    pool=setup(folder)
    t=H['rooms'][1].table
    t.start_round(t.clock())
    k=t.visit(None,t.clock())
    t.shoe=list(reversed(['2♠','5♥','2♦','4♣']))
    H['save_rooms'](Path(folder)/'hall.json')
    assert bet(t,k,{'B':1000}) is None
    if point=='confirmed':
        os._exit(71)
    while t.phase!='banker':
        t.advance(t.deadline)
    original=t.persist
    def interrupt():
        original()
        os._exit(71)
    if point=='uncommitted':
        # After ledger, wallet and road have been written, before SQLite commit.
        T.persist=lambda self:interrupt()
    t.settle(t.clock())
    os._exit(71)


def restart(folder,point):
    proc=subprocess.run([sys.executable,__file__,'worker',folder,point],check=False)
    assert proc.returncode==71
    pool=setup(folder)
    for attempt in range(2):
        H['restore_rooms'](Path(folder)/'hall.json',pool)
        t=H['rooms'][1].table
        k=next(iter(t.players))
        if attempt==0:
            assert t.phase=={'confirmed':'betting','uncommitted':'banker','committed':'result'}[point]
        if t.hand and t.phase!='result':
            pool.reserved[t.session]=t.exposure(H['stock']['human_bets'](t))
        finish(t)
        assert t.players[k]['balance']==89800 and len(t.history)==1
        assert pool.snapshot()['balance']==999000 and pool.snapshot()['reserved']==0
        assert pool.db.execute('select delta from ledger').fetchall()==[(-1000,)]
    pool.db.close()
    print('restart',point,'ok')


if __name__=='__main__':
    if len(sys.argv)>1:
        crash_worker(sys.argv[2],sys.argv[3])
    for check in (payouts,concurrent,mixed_bets,boundaries,write_failure):
        with TemporaryDirectory() as d:check(d)
    for point in ('confirmed','uncommitted','committed'):
        with TemporaryDirectory() as d:restart(d,point)
