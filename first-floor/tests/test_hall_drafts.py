# Local regression test. Temporary SQLite only.
import sys
from pathlib import Path
_HK = Path(__file__).resolve().parents[1] / 'server' / 'hk'
sys.path.insert(0, str(_HK))
import sqlite3
import time
from pathlib import Path
from runpy import run_path
import hall_ledger
from hall_tables import Tables

game=run_path(str(_HK/'baccarat-hall.py'))
db=sqlite3.connect(':memory:')
db.execute('CREATE TABLE pool(balance INTEGER,floor INTEGER,revision INTEGER)')
db.execute('INSERT INTO pool VALUES(2000,1000,0)')
db.commit()
hall=Tables(db,game)
assert len(hall.robots.desks)==108 and len(hall.robots.waiting)==game["POOL_SIZE"]
t=hall.tables[2]
now=time.monotonic()
t.start_round(now)
shoe=list(t.shoe)
for _,player in hall.robots.waiting:player["look_after"]=0
for desk,live in hall.tables.items():
    live.history=[{"result":"P"}]*5
    live.start_round(now-5)
    hall.robots.advance(desk,live,now)
    assert not live.stakes and not live.players
hall.robots.move(now)
assert 0<sum(len(s.players) for s in hall.robots.desks.values())<=3
assert db.execute('select count(*) from hk_bets').fetchone()[0]==0
assert db.execute('select balance from pool').fetchone()[0]==2000
for ref in ('auto','clear','manual','reject'):
    hall_ledger.attach(db,ref,'test'+ref,100000)
def stage(ref,version,values):
    return hall.view('test'+ref,ref,dict(screen='draft',number=2,session=t.session,round=t.round,versionDraft=version,chips=[dict(key='P',value=v) for v in values]))
hall_ledger.attach(db,'stale','teststale',100000)
stage('stale',0,[10])
try:hall.view('teststale','stale',dict(screen='bet',number=2,session=t.session,round=t.round,versionDraft=1,bets={'B':10}))
except ValueError:pass
else:raise AssertionError('mismatched confirmation accepted')
stage('auto',0,[10,10]);stage('auto',1,[10])
stage('clear',0,[10]);stage('clear',1,[])
stage('reject',0,[1000])
stage('manual',0,[10])
hall_ledger.attach(db,'no-retry','testno-retry',200000)
stage('no-retry',0,[1000])
db.execute('update pool set balance=1990');db.commit()
try:hall.view('testno-retry','no-retry',dict(screen='bet',number=2,session=t.session,round=t.round,versionDraft=1,bets={'P':1000}))
except ValueError as exc:assert '库存' in str(exc)
else:raise AssertionError('expected explicit rejection')
db.execute('update pool set balance=2000');db.commit()
b=dict(screen='bet',number=2,session=t.session,round=t.round,versionDraft=1,bets={'P':10})
hall.view('testmanual','manual',b);hall.view('testmanual','manual',b)
try:stage('manual',1,[])
except ValueError:pass
else:raise AssertionError('confirmed bet editable')
hall=Tables(db,game);t=hall.tables[2];assert t.shoe==shoe
# Release enough opposite-side headroom for the refused stake before closing.
db.execute('update pool set balance=balance+1000');db.commit()
# Keep the separate cutoff refusal larger than the available headroom.
hall_ledger.attach(db,'larger','testlarger',400000)
stage('larger',0,[3000])
hall.close_drafts(2,t,t.deadline+.1);hall.close_drafts(2,t,t.deadline+.2)
assert sorted(db.execute('select ref,stake from hk_bets'))==[('auto',1000),('manual',1000),('reject',100000)]
assert db.execute("select error from hk_drafts where ref='larger'").fetchone()[0]
assert db.execute('select balance from pool').fetchone()[0]==1980
audit=db.execute("SELECT desk,round,bets,stake_points,reserved_before,required_total,reserve_delta,pool_balance,pool_floor,available_before,accepted,reason FROM hk_close_audit WHERE ref='larger'").fetchone()
assert audit==(2,t.round,'{"P": 3000}',3000,1020,4020,3000,1980,1000,980,0,'库存不足，请减少筹码'),audit
assert db.execute("SELECT count(*),sum(accepted) FROM hk_close_audit").fetchone()==(3,2)
print('PASS 108 robot desks, simulated chips isolated, edit/clear, manual duplicate, restart, auto close twice, inventory refusal')

