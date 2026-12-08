"""运行单人库存触线演练：python work/practice-inventory-floor.py"""
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory


def main():
    hall = run_path(str(Path(__file__).with_name('baccarat-hall.py')))
    engine_globals = hall['RoadTable'].bet.__globals__
    table = hall['RoadTable'](minimum=1000, maximum=1000)
    now = table.clock()
    table.start_round(now)
    token = table.visit(None, now)
    with TemporaryDirectory() as directory:
        pool = hall['stock']['Inventory'](Path(directory))
        engine_globals['inventory'] = pool
        try:
            pool.configure(dict(balance=2000, floor=1000, revision=0))
            error = table.bet(token, dict(round=table.round, bets={'B': 1000}))
            if error:
                raise RuntimeError(error)
            pending = pool.snapshot()
            assert pending['available'] == 0 and pending['reserved'] == 1000
            print('触及水位：库存 2000，预留 1000，可用额度 0。')
            # 单人演练牌序，按闲、庄、闲、庄、闲补、庄补发出。
            cards = ['2♠', 'A♥', '3♦', 'A♣', 'A♦', 'A♠']
            for card in cards:
                table.shoe.remove(card)
            table.shoe.extend(reversed(cards))
            while table.phase != 'result':
                table.advance(table.deadline)
            assert table.out['P'] == 6 and table.out['B'] == 3
            final = pool.snapshot()
            assert final['balance'] == 3000 and final['reserved'] == 0
            assert pool.db.execute('SELECT delta FROM ledger').fetchall() == [(1000,)]
            print('闲 6 点，庄 3 点。你押庄净输 1000；库存 3000，预留 0，流水一笔 +1000。')
        finally:
            pool.db.close()


if __name__ == '__main__':
    main()
