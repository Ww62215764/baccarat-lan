"""Company-backed overseas hall. Monetary values use company minor units; pool uses points."""
import json
import hashlib
from collections import Counter
from b002_receipts import write

def install(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS hk_sessions(
        ref TEXT PRIMARY KEY, member TEXT NOT NULL, held INTEGER NOT NULL,
        available INTEGER NOT NULL, receipt TEXT, ack TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS hk_one_open ON hk_sessions(member) WHERE ack IS NULL;
    CREATE TABLE IF NOT EXISTS hk_progress(desk INTEGER PRIMARY KEY,state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS hk_rounds(
        desk INTEGER NOT NULL, session TEXT NOT NULL, round INTEGER NOT NULL, checkpoint TEXT NOT NULL,
        hand TEXT, PRIMARY KEY(desk,session,round));
    CREATE TABLE IF NOT EXISTS hk_drafts(
        ref TEXT PRIMARY KEY,desk INTEGER NOT NULL,session TEXT NOT NULL,round INTEGER NOT NULL,
        version INTEGER NOT NULL,chips TEXT NOT NULL,error TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS hk_close_audit(
        ref TEXT NOT NULL, member TEXT NOT NULL, desk INTEGER NOT NULL, session TEXT NOT NULL,
        round INTEGER NOT NULL, draft_version INTEGER NOT NULL, bets TEXT NOT NULL, stake_points INTEGER NOT NULL,
        reserved_before INTEGER NOT NULL, required_total INTEGER NOT NULL, reserve_delta INTEGER NOT NULL,
        pool_balance INTEGER, pool_floor INTEGER, available_before INTEGER,
        accepted INTEGER NOT NULL, reason TEXT NOT NULL,
        created_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY(ref,desk,session,round));
    CREATE INDEX IF NOT EXISTS hk_close_member ON hk_close_audit(member,created_utc);
    CREATE INDEX IF NOT EXISTS hk_drafts_hand ON hk_drafts(desk,session,round);
    CREATE TABLE IF NOT EXISTS hk_bets(
        ref TEXT NOT NULL,desk INTEGER NOT NULL,session TEXT NOT NULL,round INTEGER NOT NULL,
        bets TEXT NOT NULL,stake INTEGER NOT NULL,risk INTEGER NOT NULL,payout INTEGER,
        PRIMARY KEY(ref,desk,session,round));
    CREATE UNIQUE INDEX IF NOT EXISTS hk_one_pending ON hk_bets(ref) WHERE payout IS NULL;
    """)

def attach(db,ref,member,held):
    if type(held) is not int or held<100 or held%100:raise ValueError('公司锁款金额无效')
    with write(db):
        db.execute('INSERT INTO hk_sessions(ref,member,held,available) VALUES(?,?,?,?) ON CONFLICT(ref) DO NOTHING',(ref,member,held,held))
        row=db.execute('SELECT member,held,receipt FROM hk_sessions WHERE ref=?',(ref,)).fetchone()
        if tuple(row)!=(member,held,None):raise ValueError('公司原单不匹配')

def round_risk(db,key,bets,game):
    combined=Counter(bets)
    reserved=0
    for encoded_prior,held_risk in db.execute('SELECT bets,risk FROM hk_bets WHERE desk=? AND session=? AND round=? AND payout IS NULL',key):
        combined.update(json.loads(encoded_prior))
        reserved+=held_risk
    return reserved,game['stock']['liability'](combined)

def reserve(db,ref,member,table,desk,body,now,game):
    with write(db):
        _reserve(db,ref,member,table,desk,body,now,game,closing=False)

def _reserve(db,ref,member,table,desk,body,now,game,*,closing):
    bets=body.get('bets')
    if not isinstance(bets,dict) or not bets or set(bets)-{'P','B','T','BP','PP','S6'}:raise ValueError('投注位置无效')
    if any(type(v) is not int or v<=0 or v%table.minimum for v in bets.values()):raise ValueError('筹码与桌限不符')
    total=sum(bets.values())
    if not table.minimum<=total<=table.maximum:raise ValueError('超出本局桌限')
    key=(desk,table.session,table.round)
    encoded=json.dumps(bets,sort_keys=True,separators=(',',':'))
    row=db.execute('SELECT available FROM hk_sessions WHERE ref=? AND member=? AND receipt IS NULL',(ref,member)).fetchone()
    if not row or body.get('round')!=table.round:raise ValueError('原单或局号已变化')
    prior=db.execute('SELECT bets FROM hk_bets WHERE ref=? AND desk=? AND session=? AND round=?',(ref,*key)).fetchone()
    if prior:
        if prior[0]==encoded:return
        raise ValueError('本局已确认下注')
    if table.phase!='betting' or (now>=table.deadline and not closing):raise ValueError('本局已封盘')
    if row[0]<100*total:raise ValueError('积分余额不足')
    if db.execute('SELECT 1 FROM hk_bets WHERE ref=? AND payout IS NULL',(ref,)).fetchone():raise ValueError('上一局尚未开奖')
    reserved,required=round_risk(db,key,bets,game)
    risk=required-reserved
    if db.execute('UPDATE pool SET balance=balance-?,revision=revision+1 WHERE balance-floor>=?',(risk,risk)).rowcount!=1:
        raise ValueError('库存不足，请减少筹码')
    if not db.execute('SELECT 1 FROM hk_rounds WHERE desk=? AND session=? AND round=?',key).fetchone():
        checkpoint=json.dumps(game['table_record'](table,now),allow_nan=False)
        db.execute('INSERT INTO hk_rounds(desk,session,round,checkpoint) VALUES(?,?,?,?)',(*key,checkpoint))
    db.execute('INSERT INTO hk_bets(ref,desk,session,round,bets,stake,risk) VALUES(?,?,?,?,?,?,?)',(ref,*key,encoded,100*total,risk))
    db.execute('UPDATE hk_sessions SET available=available-? WHERE ref=?',(100*total,ref))

def close_draft(db,ref,member,table,desk,bets,now,game,version):
    key=(desk,table.session,table.round)
    with write(db):
        reserved,required=round_risk(db,key,bets,game)
        balance,floor,available=db.execute('SELECT balance,floor,balance-floor FROM pool').fetchone()
        db.execute('SAVEPOINT close_bet')
        reason=''
        try:
            _reserve(db,ref,member,table,desk,dict(round=table.round,bets=bets),now,game,closing=True)
        except ValueError as exc:
            db.execute('ROLLBACK TO close_bet')
            reason=str(exc)
        db.execute('RELEASE close_bet')
        db.execute("""INSERT INTO hk_close_audit(ref,member,desk,session,round,draft_version,bets,
            stake_points,reserved_before,required_total,reserve_delta,pool_balance,pool_floor,
            available_before,accepted,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (ref,member,*key,version,json.dumps(bets,sort_keys=True),sum(bets.values()),reserved,required,
             required-reserved,balance,floor,available,int(not reason),reason))
        db.execute("UPDATE hk_drafts SET chips='[]',error=? WHERE ref=?",(reason,ref))
    return not reason

def settle(db,desk,table,core,progress=None):
    key=(desk,table.session,table.round)
    with write(db):
        pending=db.execute('SELECT ref,bets,stake,risk FROM hk_bets WHERE desk=? AND session=? AND round=? AND payout IS NULL',key).fetchall()
        if progress is not None:
            db.execute('INSERT OR REPLACE INTO hk_progress VALUES(?,?)',(desk,progress))
        if not pending:return
        if table.phase!='result':raise ValueError('本局尚未开奖')
        shoe=json.loads(db.execute('SELECT checkpoint FROM hk_rounds WHERE desk=? AND session=? AND round=?',key).fetchone()[0])['shoe']
        hand=core['deal_hand']([c for c in shoe if c is not None].pop)
        outcome=core['score'](hand)
        if hand!=table.hand or outcome!=table.out:raise ValueError('牌序核对失败')
        release=0
        for ref,encoded,stake,risk in pending:
            payout=core['returns']({k:100*v for k,v in json.loads(encoded).items()},hand,outcome)
            delta=stake-payout
            if delta%100:raise ValueError('库存预留核对失败')
            release+=risk+delta//100
            db.execute('UPDATE hk_sessions SET available=available+? WHERE ref=?',(payout,ref))
            db.execute('UPDATE hk_bets SET payout=? WHERE ref=? AND desk=? AND session=? AND round=?',(payout,ref,*key))
        if release<0:raise ValueError('库存预留核对失败')
        db.execute('UPDATE pool SET balance=balance+?,revision=revision+1',(release,))
        db.execute('UPDATE hk_rounds SET hand=? WHERE desk=? AND session=? AND round=?',(json.dumps(hand),*key))

def seal(db,ref,member):
    with write(db):
        if db.execute("SELECT 1 FROM hk_drafts WHERE ref=? AND chips<>'[]' AND error=''",(ref,)).fetchone():
            raise ValueError('本局有待确认筹码，请清空或等待封盘')
        db.execute('DELETE FROM hk_drafts WHERE ref=?',(ref,))

        row=db.execute('SELECT held,available,receipt FROM hk_sessions WHERE ref=? AND member=?',(ref,member)).fetchone()
        if not row:raise ValueError('找不到公司原单')
        held,available,receipt=row
        if receipt:return receipt
        stake,payout,pending=db.execute('SELECT coalesce(sum(stake),0),coalesce(sum(payout),0),count(*)-count(payout) FROM hk_bets WHERE ref=?',(ref,)).fetchone()
        if pending:raise ValueError('等待原局开奖结果')
        if available!=held-stake+payout:raise ValueError('原单余分核对失败')
        receipt=json.dumps(dict(version=2,ledger='company',region='overseas',member=member,ref=ref,held=held,stake=stake,payout=payout,returned=available),sort_keys=True,separators=(',',':'))
        db.execute('UPDATE hk_sessions SET receipt=? WHERE ref=?',(receipt,ref))
        return receipt

def acknowledge(db,ref,member,reply):
    with write(db):
        row=db.execute('SELECT receipt,available,ack FROM hk_sessions WHERE ref=? AND member=?',(ref,member)).fetchone()
        if not row or not row[0] or reply.get('originalOrder')!=ref or reply.get('receiptId')!=hashlib.sha256(row[0].encode()).hexdigest() or reply.get('returnedMinor')!=row[1]:
            raise ValueError('公司回执与原单不符')
        if not row[2]:db.execute('UPDATE hk_sessions SET ack=? WHERE ref=?',(json.dumps(reply),ref))

