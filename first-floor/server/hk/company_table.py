"""One formal B002 session at a time. Transactions use the inventory database."""
import json
import re
from datetime import datetime, timezone
from b002_receipts import write


def install(db):
    schema="""
    CREATE TABLE IF NOT EXISTS b002_company_sessions(
      ref TEXT PRIMARY KEY, held INTEGER NOT NULL CHECK(held>=100 AND held%100=0),
      round_key TEXT, market TEXT, stake INTEGER NOT NULL DEFAULT 0,
      reserved_points INTEGER NOT NULL DEFAULT 0, checkpoint TEXT,
      receipt TEXT, company_ack TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS b002_single_session ON b002_company_sessions((1))
      WHERE company_ack IS NULL;
    """
    with write(db):
        existing=db.execute("SELECT sql FROM sqlite_master WHERE name='b002_company_sessions'").fetchone()
        legacy=existing and "CHECK(held=9800)" in existing[0]
        if legacy:
            db.execute("ALTER TABLE b002_company_sessions RENAME TO b002_company_sessions_old")
            db.execute("DROP INDEX IF EXISTS b002_single_session")
        for statement in schema.strip().split(";"):
            if statement.strip():db.execute(statement)
        if legacy:
            db.execute("INSERT INTO b002_company_sessions SELECT * FROM b002_company_sessions_old")
            db.execute("DROP TABLE b002_company_sessions_old")


def attach(db, company_state):
    """Only call with the authenticated open/state response from the company."""
    ref=company_state.get('active')
    if (company_state.get('member')!='900000001' or not isinstance(ref,str)
            or not re.fullmatch(r'BH[0-9a-f]{30}',ref)):
        raise ValueError('公司原单无效')
    held=company_state.get('held')
    if type(held) is not int or held<100 or held%100:raise ValueError('公司锁分回执无效')
    with write(db):
        db.execute('INSERT INTO b002_company_sessions(ref,held) VALUES(?,?) ON CONFLICT(ref) DO NOTHING',(ref,held))
        if db.execute('SELECT held FROM b002_company_sessions WHERE ref=?',(ref,)).fetchone()[0]!=held:raise ValueError('公司锁分金额不一致')
        if db.execute('SELECT company_ack FROM b002_company_sessions WHERE ref=?',(ref,)).fetchone()[0] is not None:
            raise ValueError('公司原单已结算')
    return ref


def reserve(db,ref,table,body,table_record,liability,clock):
    """Caller holds B002's lock. The shoe checkpoint and stock move commit together."""
    from collections import Counter
    bets=body.get('bets')
    if not isinstance(bets,dict) or len(bets)!=1:
        raise ValueError('本次只接受一笔 10 分下注')
    market,value=next(iter(bets.items()))
    if market not in ('P','B','T','PP','BP','S6') or type(value) is not int or value!=10:
        raise ValueError('本次只接受一笔 10 分下注')
    key=f'{table.session}/{table.round}'
    with write(db):
        row=db.execute('SELECT round_key,market,receipt,held FROM b002_company_sessions WHERE ref=?',(ref,)).fetchone()
        if not row or row[2] is not None or body.get('round')!=table.round:
            raise ValueError('原单或局号已变化')
        if row[0] is not None:
            if tuple(row[:2])==(key,market):return
            raise ValueError('本单已接受下注')
        if row[3]<value*100:raise ValueError('桌面余额不足')
        now=clock()
        if table.phase!='betting' or now>=table.deadline:
            raise ValueError('已封盘')
        risk=liability(Counter(bets))
        checkpoint=json.dumps(table_record(table,now),allow_nan=False)
        if db.execute('UPDATE pool SET balance=balance-?,revision=revision+1 WHERE balance-floor>=?',
                      (risk,risk)).rowcount!=1:
            raise ValueError('库存不足')
        db.execute('''UPDATE b002_company_sessions SET round_key=?,market=?,stake=1000,
                      reserved_points=?,checkpoint=? WHERE ref=?''',(key,market,risk,checkpoint,ref))


def restore(db,table,cut_card,clock):
    row=db.execute('''SELECT checkpoint,round_key FROM b002_company_sessions
                      WHERE checkpoint IS NOT NULL AND receipt IS NULL''').fetchone()
    if row is None:return
    state=json.loads(row[0])
    if f"{state['session']}/{state['round']}"!=row[1]:
        raise ValueError('牌局快照与原单不符')
    now=clock()
    state['shoe']=[cut_card if card is None else card for card in state['shoe']]
    state['done']=set(state['done'])
    for field in ('since','deadline'):state[field]+=now
    for player in state['players'].values():player['seen']+=now
    vars(table).update(state)


def seal(db,ref,table,core):
    """Called under table lock on the result phase, or on exit with no bet."""
    with write(db):
        row=db.execute('''SELECT held,round_key,market,stake,reserved_points,checkpoint,receipt
                          FROM b002_company_sessions WHERE ref=?''',(ref,)).fetchone()
        if row is None:raise ValueError('找不到原单')
        held,key,market,stake,risk,checkpoint,existing=row
        if existing:return existing
        hand=None
        payout=0
        if stake:
            if key!=f'{table.session}/{table.round}' or table.phase!='result':
                raise ValueError('等待原局开奖结果')
            cards=[card for card in json.loads(checkpoint)['shoe'] if card is not None]
            hand=core['deal_hand'](cards.pop)
            outcome=core['score'](hand)
            if hand!=table.hand or outcome!=table.out:
                raise ValueError('结果与接单时的牌序不符')
            payout=core['returns']({market:stake},hand,outcome)
            delta=stake-payout
            if delta%100 or risk+delta//100<0:
                raise ValueError('赔付超出原单预留')
            if db.execute('UPDATE pool SET balance=balance+?,revision=revision+1',
                          (risk+delta//100,)).rowcount!=1:raise ValueError('库存记录异常')
        receipt=json.dumps(dict(version=1,ledger='company',region='overseas',table='B002',
            member='900000001',ref=ref,round=key,hand=hand,market=market,held=held,stake=stake,
            payout=payout,returned=held-stake+payout),sort_keys=True,separators=(',',':'),ensure_ascii=False)
        db.execute('UPDATE b002_company_sessions SET receipt=? WHERE ref=?',(receipt,ref))
        return receipt


def acknowledge(db,ref,reply):
    import hashlib
    with write(db):
        row=db.execute('SELECT receipt,company_ack FROM b002_company_sessions WHERE ref=?',(ref,)).fetchone()
        if not row or not row[0]:raise ValueError('原单未封单')
        if (reply.get('originalOrder')!=ref or reply.get('receiptId')!=hashlib.sha256(row[0].encode()).hexdigest()
                or reply.get('returnedMinor')!=json.loads(row[0])['returned']
                or type(reply.get('availableMinor')) is not int):
            raise ValueError('公司回执与原单不符')
        if row[1] is None:
            db.execute('UPDATE b002_company_sessions SET company_ack=? WHERE ref=?',
                       (datetime.now(timezone.utc).isoformat(),ref))
