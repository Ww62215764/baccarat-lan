"""Account cutover, login, funding and audit invariants against isolated SQLite files."""
import json
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from threading import Event


def load(folder):
    h=run_path(str(Path(__file__).with_name('baccarat-hall.py')))
    pool=h['stock']['Inventory'](folder)
    h['SharedTable'].persist.__globals__['inventory']=pool
    return h,pool


def check(folder):
    h,pool=load(folder)
    rooms=h['rooms']
    t=rooms[2].table
    cp=folder/'tables.json'
    pool.configure(dict(balance=2000,floor=1000,revision=0))
    t.advance(t.deadline)
    t.shoe=['4♠']*24
    anonymous=t.visit(None,t.clock())
    t.players['bot']={'bot':True,'balance':1000,'seen':0,'style':'early','stay':2,'units':1,
                      'rest':0,'preferred':'P','planned':t.round}
    assert t.bet(anonymous,dict(round=t.round,bets={'B':1000})) is None
    assert t.bet('bot',dict(round=t.round,bets={'P':10})) is None
    t.done.add(anonymous)
    h['save_rooms'](cp)
    before=(t.session,t.shoe[:],t.history[:],t.deadline,pool.snapshot())
    pool.db.execute('PRAGMA query_only=1')
    try:
        h['retire_anonymous'](rooms,pool)
        raise AssertionError('migration should roll back')
    except sqlite3.OperationalError:
        assert anonymous in t.stakes
    pool.db.execute('PRAGMA query_only=0')
    assert h['retire_anonymous'](rooms,pool)==1
    assert t.stakes=={'bot':{'P':10}} and anonymous not in t.done and anonymous not in t.players
    assert before==(t.session,t.shoe,t.history,t.deadline,pool.snapshot())
    assert h['retire_anonymous'](rooms,pool)==0
    pool.db.close()

    h,pool=load(folder)
    h['restore_rooms'](cp,pool)
    t=h['rooms'][2].table
    assert anonymous not in t.players and t.stakes=={'bot':{'P':10}} and t.shoe==before[1]
    assert h['retire_anonymous'](h['rooms'],pool)==0
    assert pool.create_account('account-qa','test-password-1')['balance']==0
    user=pool.login('Account-QA','test-password-1')
    token=pool.issue_session(user)
    player=t.visit('new',t.clock(),new_token='new',opening_balance=0)
    pool.link_seat(t,player,user)
    order='credit-check-01'
    pool.db.executescript("CREATE TEMP TRIGGER failed_credit BEFORE INSERT ON credit_orders BEGIN SELECT RAISE(ABORT,'fail credit'); END;")
    try:
        pool.credit('account-qa',1000,order)
        raise AssertionError('credit failure missing')
    except sqlite3.IntegrityError:
        assert pool.account_info(user)['balance']==0 and pool.credit_order(order) is None
    pool.db.execute('DROP TRIGGER failed_credit')
    pool.credit('account-qa',1000,order)
    assert t.bet(player,dict(round=t.round,bets={'B':1000})) is None
    assert pool.account_info(user)['balance']==0
    while t.phase!='result':
        t.advance(t.deadline)
    assert pool.account_info(user)['balance']==1000
    event=pool.history()['rows'][0]
    assert event['kind']=='settle' and event['room']==2 and event['delta']==0
    assert len(event['detail'])==1 and event['detail'][0]['bets']=={'B':1000} and event['detail'][0]['paid']==1000
    pool.db.close()
    h,pool=load(folder)
    assert pool.session_account(token)==user and pool.account_info(user)['balance']==1000
    assert pool.credit('account-qa',1000,order)['balance_after']==1000
    assert [r['kind'] for r in pool.history()['rows']]==['settle','config']
    h['restore_rooms'](cp,pool)
    assert h['rooms'][2].table.phase=='result' and len(h['rooms'][2].table.history)==1
    pool.db.close()


def check_busy(folder):
    h,pool=load(folder)
    rooms=h['rooms']
    busy,other=rooms[1],rooms[2]
    entered,release,advanced=Event(),Event(),Event()
    def slow(now):
        entered.set()
        assert release.wait(3)
    busy.table.advance=slow
    other.table.advance=lambda now:advanced.set()
    with ThreadPoolExecutor(2) as workers:
        try:
            h['advance_rooms']({1:busy,2:other},{},time.monotonic(),workers,{})
            assert entered.wait(1) and advanced.wait(1)
            assert h['lobby_row'](busy,time.monotonic(),'')['history']==[]
        finally:
            release.set()
    pool.db.close()


if __name__=='__main__':
    with TemporaryDirectory() as tmp:
        check(Path(tmp))
    with TemporaryDirectory() as tmp:
        check_busy(Path(tmp))
    print('PASS account cutover rollback and recovery, bot/road/shoe preservation, funding rollback, shared wallet, audited settlement, busy-room isolation.')

