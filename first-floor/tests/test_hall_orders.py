# Local regression test. Temporary SQLite only.
import sys
from pathlib import Path
_HK = Path(__file__).resolve().parents[1] / 'server' / 'hk'
sys.path.insert(0, str(_HK))
"""Offline hall regressions using the company ledger, original table engine and a disposable pool."""
import hashlib
import json
import sqlite3
import tempfile
import time
from pathlib import Path
from runpy import run_path
from hall_tables import Tables
import hall_ledger as ledger


def run():
    game=run_path(str(_HK/'baccarat-hall.py'))
    with tempfile.TemporaryDirectory() as tmp:
        db=sqlite3.connect(str(Path(tmp)/'orders.db'))
        try:
            db.execute('CREATE TABLE pool(balance INTEGER,floor INTEGER,revision INTEGER)')
            db.execute('INSERT INTO pool VALUES(2000,1000,0)')
            db.commit()
            tables=Tables(db,game)
            refs=['BA'+'1'*30,'BA'+'2'*30]
            members=['90001','90002']
            for ref,member in zip(refs,members):ledger.attach(db,ref,member,1000000)
            for n in range(1,109):
                state=tables.view(members[0],refs[0],dict(screen='desk',number=n))['state']
                assert state['limits']==list(game['limits_for'](n)) and state['balance']==10000
            t=tables.tables[2]
            t.start_round(time.monotonic())
            start_shoe=list(t.shoe)
            for i,market in enumerate(('P','B')):
                tables.view(members[i],refs[i],dict(screen='draft',number=2,session=t.session,round=t.round,versionDraft=0,chips=[dict(key=market,value=10)]))
                body=dict(screen='bet',number=2,session=t.session,round=t.round,versionDraft=1,bets={market:10})
                tables.view(members[i],refs[i],body)
                tables.view(members[i],refs[i],body)
            assert t.shoe==start_shoe and db.execute('SELECT balance FROM pool').fetchone()[0]==2000
            # Crashing between confirmed bets and deal restores both seats and the exact shoe.
            tables=Tables(db,game)
            t=tables.tables[2]
            assert t.shoe==start_shoe
            t.deadline=time.monotonic()-.01
            tables.advance()
            assert t.phase=='deal'
            dealt=t.hand
            tables=Tables(db,game)
            t=tables.tables[2]
            assert t.phase=='deal' and t.hand==dealt
            clock=t.deadline+.01
            while t.phase!='result':
                t.advance(clock)
                group=game['engine']['SQUEEZE_GROUPS'].get(t.phase)
                for i,market in enumerate(('P','B')):
                    state=tables.view(members[i],refs[i],dict(screen='desk',number=2))['state']
                    assert state['canSqueeze']==bool(group and market==group[0])
                    if state['canSqueeze']:
                        done=dict(screen='done',number=2,round=t.round,phase=t.phase)
                        assert tables.view(members[i],refs[i],done)['state']['done']
                        assert tables.view(members[i],refs[i],done)['state']['done']
                clock=t.deadline+.01
            tables.record_result(2,t,time.monotonic())
            tables.record_result(2,t,time.monotonic())
            restored=Tables(db,game).tables[2]
            assert restored.history==t.history and restored.session==t.session and restored.hand==t.hand
            for i in range(2):
                raw=ledger.seal(db,refs[i],members[i]);receipt=json.loads(raw)
                assert receipt['stake']==1000 and receipt['returned']==receipt['held']-1000+receipt['payout']
                ack=dict(originalOrder=refs[i],receiptId=hashlib.sha256(raw.encode()).hexdigest(),returnedMinor=receipt['returned'])
                for _ in range(2):ledger.acknowledge(db,refs[i],members[i],ack)
                try:ledger.seal(db,refs[i],members[1-i])
                except ValueError:pass
                else:raise AssertionError('other member accessed the order')
            assert db.execute('SELECT count(*) FROM hk_bets').fetchone()[0]==2
            assert db.execute('SELECT balance>=floor FROM pool').fetchone()[0]
        finally:db.close()


if __name__=='__main__':
    run()
    print('PASS 108 limits, duplicate bets, two members, shoe restart, squeeze ownership and replay, road recovery, settlement isolation')

