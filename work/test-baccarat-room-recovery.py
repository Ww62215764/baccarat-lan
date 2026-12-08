"""Exercise on-disk room recovery across actual process kills, without a listener."""
import json
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory


def fingerprint(table, marker):
    return dict(session=table.session, round=table.round, shoe_number=table.shoe_number,
                shoe=[None if card is marker else card for card in table.shoe],
                burned=table.burned, hand=table.hand, out=table.out, history=table.history,
                phase=table.phase, marker_phase=table.marker_phase, marker_at=table.marker_at,
                tail=table.tail, stakes=table.stakes, done=sorted(table.done),
                balances={k:p['balance'] for k,p in table.players.items()},
                void=table.void_round, seq=table.journal_seq)


def worker(folder, stage):
    hall = run_path(str(Path(__file__).with_name('baccarat-hall.py')))
    rooms = hall['rooms']
    pool = hall['stock']['Inventory'](folder)
    hall['SharedTable'].bet.__globals__['inventory'] = pool
    checkpoint = folder / 'baseline.json'
    marker = hall['engine']['CUT_CARD']
    deal, void, empty, bots = [rooms[n].table for n in range(1, 5)]

    def snapshot():
        return dict(tables=[fingerprint(t,marker) for t in (deal,void,empty,bots)],
                    pool=pool.snapshot(), holds=pool.reserved.copy(),
                    ledger=pool.db.execute('SELECT id,delta FROM ledger ORDER BY id').fetchall())

    def serialized():
        return json.dumps(snapshot(),sort_keys=True)

    def confirm(table, token, side):
        assert table.bet(token, dict(round=table.round,bets={side:1000})) is None

    def finish(table):
        for _ in range(12):
            if table.phase == 'result':
                return
            table.advance(table.deadline)
        raise AssertionError(table.phase)

    saved = folder / 'expected.json'
    if stage == 'fail':
        pool.configure(dict(balance=2000,floor=1000,revision=0))
        for t in (deal,void,empty,bots):
            t.advance(t.deadline)
        deal.shoe = ['K♣']*20 + ['4♣','2♦','5♥','2♠',marker]
        void.shoe = ['4♠']*20
        bettors = [t.visit(None,t.clock()) for t in (deal,void)]
        bot = dict(bot=True, seen=bots.clock(), balance=88800, stay=8,
                   rest=0, preferred='B', units=1, style='early', planned=None)
        bots.players['robot'] = bot
        hall['save_rooms'](checkpoint)
        confirm(deal,bettors[0],'B')
        confirm(void,bettors[1],'PP')
        for _ in range(4):
            for t in (empty,bots):
                if t.phase == 'result':
                    t.advance(t.deadline)
            # Use the normal timed robot order and confirmation path.
            bots.players['robot']['planned'] = bots.round
            bots.bot_plan = [dict(token='robot', bets={'B':1000}, delay=2)]
            bots.advance(bots.since+3)
            assert bots.stakes == {'robot':{'B':1000}} and not empty.stakes
            for t in (empty,bots):
                finish(t)
        assert len(empty.history)==len(bots.history)==4
        assert not empty.players and all(p['bot'] for p in bots.players.values())
        assert all(t.players[k]['balance']==87800 for t,k in zip((deal,void),bettors))
        before = serialized()
        journal = pool.db.execute('SELECT * FROM room_journal ORDER BY session').fetchall()
        pool.db.execute('PRAGMA query_only=ON')
        for failure in ('statement','commit'):
            if failure == 'commit':
                pool.db.executescript("""
                    PRAGMA query_only=OFF;
                    PRAGMA foreign_keys=ON;
                    CREATE TABLE parent(id INTEGER PRIMARY KEY);
                    CREATE TABLE child(id INTEGER REFERENCES parent DEFERRABLE INITIALLY DEFERRED);
                    CREATE TEMP TRIGGER fail_commit AFTER INSERT ON room_journal
                    BEGIN INSERT INTO child VALUES(1); END;
                """)
            for table in (deal,void):
                try:
                    table.advance(table.deadline)
                except (sqlite3.OperationalError,sqlite3.IntegrityError) as error:
                    assert ('readonly' if failure=='statement' else 'FOREIGN KEY') in str(error)
                else:
                    raise AssertionError(failure)
                assert serialized()==before
                assert pool.db.execute('SELECT * FROM room_journal ORDER BY session').fetchall()==journal
        assert pool.snapshot()['reserved']==0
    else:
        hall['restore_rooms'](checkpoint,pool)
        hall['restore_reservations'](rooms,pool)
        assert serialized()==saved.read_text(encoding='utf8'), stage
        banker, pair = next(iter(deal.players)), next(iter(void.players))
        if stage == 'retry':
            for t in (deal,void):
                t.advance(t.deadline)
            assert deal.phase=='deal' and deal.marker_phase=='deal'
            assert deal.hand=={'P':['2♠','2♦'],'B':['5♥','4♣']} and deal.shoe==['K♣']*20
            assert deal.players[banker]['balance']==87800 and pool.reserved=={deal.session:1000}
            assert void.phase=='betting' and void.snapshot(pair,void.clock())['refundedRound']
            assert void.players[pair]['balance']==88800 and not void.stakes
            assert void.shoe==['4♠']*20 and void.shoe_number==1
            assert (pool.snapshot()['balance'],pool.snapshot()['floor'])==(2000,1000)
        elif stage == 'settle':
            finish(deal)
            deal.settle(deal.clock())
            assert deal.players[banker]['balance']==89800 and len(deal.history)==1
            assert deal.tail and void.players[pair]['balance']==88800
            assert pool.snapshot()['balance']==pool.snapshot()['floor']==1000 and not pool.reserved
            assert pool.db.execute('SELECT delta FROM ledger').fetchall()==[(-1000,)]
            # Resume both unattended tables and kill mid-fifth hand.
            for t in (empty,bots):
                t.advance(t.deadline)
                t.advance(t.deadline)
                assert t.phase=='deal' and len(t.history)==4
            void.advance(void.deadline)
            assert void.phase=='deal' and void.shoe==['4♠']*16
        elif stage == 'verify':
            for t in (empty,bots):
                finish(t)
                assert len(t.history)==5
            assert pool.snapshot()['balance']==1000 and not pool.reserved
            assert pool.db.execute('SELECT delta FROM ledger').fetchall()==[(-1000,)]
            return
    saved.write_text(serialized(),encoding='utf8')
    (folder/stage).touch()
    while True:
        time.sleep(1)


def run_test():
    with TemporaryDirectory() as temp:
        folder = Path(temp)
        for stage in ('fail','retry','settle','verify'):
            proc = subprocess.Popen([sys.executable,__file__,temp,stage])
            try:
                if stage=='verify':
                    assert proc.wait(timeout=30)==0
                else:
                    limit = time.monotonic()+30
                    while not (folder/stage).exists():
                        if proc.poll() is not None or time.monotonic()>limit:
                            raise AssertionError(f'{stage}: {proc.poll()}')
                        time.sleep(.025)
                    proc.kill()
                    assert proc.wait(timeout=10)!=0
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
    print('PASS: deal/refund write and commit failures, retry, three process kills, '
          'exact shoe/road/wallet/hold recovery, four unattended rounds and a resumed fifth.')


if __name__=='__main__':
    if len(sys.argv)>1:
        worker(Path(sys.argv[1]),sys.argv[2])
    else:
        run_test()
