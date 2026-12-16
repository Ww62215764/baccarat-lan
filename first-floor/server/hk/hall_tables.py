"""Shared company hall tables. Callers serialize access with lock."""
import copy
import json
import logging
from collections import deque
from types import SimpleNamespace
import threading
import time

import hall_ledger

robot_log = logging.getLogger('hall.robots')
robot_log.setLevel(logging.INFO)

class RobotSeats:
    """Simulated seats follow the live round but never enter its stake or wallet ledger."""
    def __init__(self, game, tables):
        self.game = game
        self.waiting = deque()
        self.rooms = {desk: SimpleNamespace(table=game['engine']['Table'](minimum=t.minimum,maximum=t.maximum))
                      for desk,t in tables.items()}
        self.desks = {desk:room.table for desk,room in self.rooms.items()}
        for sim in self.desks.values():
            sim.manages_seats = True
        self.hands = {}
        self.paid = {}
        self.next_move = 0
        game['fill_pool'](self.rooms,self.waiting)

    def move(self,now):
        if now >= self.next_move:
            self.game['move_seats'](self.rooms,self.waiting)
            self.next_move = now + .25

    def advance(self, desk, live, now):
        sim = self.desks[desk]
        hand = (live.session, live.round)
        if self.hands.get(desk) != hand:
            self.hands[desk] = hand
            sim.stakes = {}
            sim.bot_plan = []
        sim.history = live.history
        sim.phase, sim.round = live.phase, live.round
        sim.since, sim.deadline = live.since, live.deadline
        if live.phase == 'betting':
            sim.simulate_bets(now)
        elif live.phase == 'result' and self.paid.get(desk) != hand:
            for key, bets in sim.stakes.items():
                sim.players[key]['balance'] += self.game['engine']['returns'](bets, live.hand, live.out)
            pattern=self.game['road_pattern']
            previous=pattern(live.history[:-1])[0]
            if previous and previous!=pattern(live.history)[0]:
                for key,player in sim.players.items():
                    if not player.get('break_round'):
                        player.update(break_round=live.round,settled_bet=dict(sim.stakes.get(key,{})))
            self.paid[desk] = hand

class Tables:
    def __init__(self,db,game):
        self.db=db
        self.game=game
        self.lock=threading.RLock()
        self.tables={n:game['engine']['Table'](minimum=lo,maximum=hi)
                     for n in range(1,109) for lo,hi in [game['limits_for'](n)]}
        self.robots = RobotSeats(game, self.tables)
        hall_ledger.install(db)
        self.recorded={}
        self.unsaved=set()
        saved=dict(db.execute('SELECT desk,state FROM hk_progress'))
        for desk,session,round_no,checkpoint in db.execute('SELECT desk,session,round,checkpoint FROM hk_rounds WHERE hand IS NULL'):
            progress=json.loads(saved.get(desk,'{}'))
            if (progress.get('session'),progress.get('round'))!=(session,round_no):
                saved[desk]=checkpoint
        for desk,checkpoint in saved.items():
            table=self.tables[desk]
            data=json.loads(checkpoint)
            now=time.monotonic()
            data['shoe']=[game['engine']['CUT_CARD'] if c is None else c for c in data['shoe']]
            data['done']=set(data['done'])
            wall=data.pop('saved_wall',None)
            elapsed=max(0,time.time()-wall) if wall is not None else max(0,data['deadline'])
            data['since']-=elapsed
            data['deadline']-=elapsed
            data['since']+=now
            data['deadline']+=now
            for player in data['players'].values():player['seen']+=now
            vars(table).update(data)
            for ref,bets in db.execute('SELECT ref,bets FROM hk_bets WHERE desk=? AND session=? AND round=?',(desk,table.session,table.round)):
                self.seat(table,ref,now)
                table.stakes[ref]=json.loads(bets)

    def checkpoint(self,table,now):
        data=self.game['table_record'](table,now)
        data['saved_wall']=time.time()
        return json.dumps(data,allow_nan=False)

    def save(self,desk,t,now):
        self.unsaved.add(desk)
        with hall_ledger.write(self.db):
            self.db.execute('INSERT OR REPLACE INTO hk_progress VALUES(?,?)',(desk,self.checkpoint(t,now)))
        self.unsaved.discard(desk)

    @staticmethod
    def seat(table,ref,now):
        player=table.players.setdefault(ref,{'seen':now,'balance':0})
        player['seen']=now

    def record_result(self,desk,table,now):
        key=(table.session,table.round)
        if self.recorded.get(desk)==key:return
        progress=self.checkpoint(table,now)
        hall_ledger.settle(self.db,desk,table,self.game['engine'],progress)
        self.recorded[desk]=key

    def stage(self,desk,t,ref,body,now,available):
        if t.phase!='betting' or now>=t.deadline or body.get('session')!=t.session or body.get('round')!=t.round:
            raise ValueError('本局已封盘')
        if ref in t.stakes:raise ValueError('本局已确认下注')
        chips=body.get('chips')
        if 'compactChips' in body:
            compact=body['compactChips']
            if ('chips' in body or not isinstance(compact,list) or len(compact)>1000
                or any(not isinstance(pair,list) or len(pair)!=2 for pair in compact)):
                raise ValueError('筹码无效')
            chips=[{'key':key,'value':value} for key,value in compact]
        if not isinstance(chips,list) or len(chips)>1000:raise ValueError('筹码无效')
        total=0
        for chip in chips:
            if not isinstance(chip,dict) or chip.get('key') not in ('P','B','T','BP','PP','S6') or type(chip.get('value')) is not int or chip['value']<=0 or chip['value']%t.minimum:
                raise ValueError('筹码与桌限不符')
            total+=chip['value']
        if total>t.maximum or total*100>available:raise ValueError('超出可用余额或桌限')
        with hall_ledger.write(self.db):
            prior=self.db.execute('SELECT desk,session,round,version,chips,error FROM hk_drafts WHERE ref=?',(ref,)).fetchone()
            same=prior and tuple(prior[:3])==(desk,t.session,t.round)
            if prior and not same and prior[4]!='[]' and not prior[5]:raise ValueError('请先处理另一桌的筹码')
            version=prior[3] if same else 0
            if body.get('versionDraft')!=version:raise ValueError('筹码已更新，请核对后重试')
            self.db.execute('INSERT OR REPLACE INTO hk_drafts VALUES(?,?,?,?,?,?,?)',(ref,desk,t.session,t.round,version+1,json.dumps(chips),''))
            if chips:
                self.db.execute('INSERT OR REPLACE INTO hk_progress VALUES(?,?)',(desk,self.checkpoint(t,now)))

    def close_drafts(self,desk,t,now):
        rows=self.db.execute("SELECT d.ref,s.member,d.chips,d.version FROM hk_drafts d JOIN hk_sessions s USING(ref) WHERE desk=? AND session=? AND round=? AND chips<>'[]' AND error='' AND s.receipt IS NULL ORDER BY d.rowid",(desk,t.session,t.round)).fetchall()
        for ref,member,encoded,version in rows:
            bets={}
            for chip in json.loads(encoded):
                key=chip['key']
                bets[key]=bets.get(key,0)+chip['value']
            if hall_ledger.close_draft(self.db,ref,member,t,desk,bets,now,self.game,version):
                self.seat(t,ref,now)
                t.stakes[ref]=bets

    def advance(self):
        # The table registry is fixed at startup. Keep each transition atomic
        # while allowing wallet requests between different tables' checkpoints.
        for desk,table in self.tables.items():
            with self.lock:
                now=time.monotonic()
                try:
                    if desk in self.unsaved:self.save(desk,table,now)
                    if table.phase=='result':self.record_result(desk,table,now)
                    try:
                        self.robots.advance(desk,table,now)
                    except Exception:
                        logging.exception('Robot simulation error at B%03d',desk)
                    if table.phase=='betting' and now>=table.deadline:
                        self.close_drafts(desk,table,now)
                    phase=(table.session,table.round,table.phase,table.tail)
                    table.advance(now)
                    if phase!=(table.session,table.round,table.phase,table.tail):
                        self.save(desk,table,now)
                    if table.phase=='betting' and not table.stakes:
                        for ref in list(table.players):
                            if now-table.players[ref]['seen']>60:del table.players[ref]
                except Exception:
                    logging.exception('海外桌 %03d 暂停推进，等待原局核对',desk)

        with self.lock:
            self.robots.move(time.monotonic())

    def _hall_rows(self,body,now,available):
        versions=body.get('versions',[])
        result=[]
        for i,t in self.tables.items():
            revision=f'{t.session}/{t.round}/{len(t.history)}'
            item=dict(phase=t.phase,remaining=max(0,int((t.deadline-now)*1000)),revision=revision,limits=[t.minimum,t.maximum],online=t.online_players(now),botSeats=len(self.robots.desks[i].players))
            # Keep positional rows compatible. This read is scoped to the
            # authenticated session and is independent of road revisions.
            if i==1:item['availableMinor']=available
            if not isinstance(versions,list) or len(versions)<i or versions[i-1]!=revision:item['history']=t.history[:]
            result.append(item)
        return result

    def observe(self,body,available):
        # Same live phase, published cards, roads and table limits as a player.
        # Never join a seat, checkpoint the shoe, or look up an order.
        with self.lock:
            screen=body.get('screen')
            if screen not in ('hall','desk'):
                raise ValueError('可查看牌桌，当前没有可投注的整分')
            now=time.monotonic()
            if screen=='hall':return self._hall_rows(body,now,available)
            desk=body.get('number')
            if type(desk)!=int or desk not in self.tables:raise ValueError('桌号无效')
            t=self.tables[desk]
            public=copy.copy(t)
            public.players=t.players.copy()
            # An ephemeral object cannot collide with any real player's order.
            guest=object()
            public.players[guest]={'seen':now-60,'balance':available/100}
            state=public.snapshot(guest,now)
            state.update(visitOnly=True,holdsSqueeze=False,canSqueeze=False,squeeze=[],
                         draftVersion=0,draftChips=[],draftError='',confirmed={},net=None)
            sim=self.robots.desks[desk]
            state['botSeats']=len(sim.players)
            state['publicBets']['bots']=sim.public_bets(None)['bots'] if self.robots.hands.get(desk)==(t.session,t.round) else {}
            return dict(state=state)

    def view(self,member,ref,body):
        with self.lock:
            row=self.db.execute('SELECT available,receipt FROM hk_sessions WHERE ref=? AND member=?',(ref,member)).fetchone()
            if not row or row[1]:raise ValueError('本场已结束')
            now=time.monotonic()
            if body.get('screen')=='hall':
                return self._hall_rows(body,now,row[0])
            desk=body.get('number')
            if type(desk)!=int or desk not in self.tables:raise ValueError('桌号无效')
            t=self.tables[desk]
            if desk in self.unsaved:self.save(desk,t,now)
            if body.get('screen')=='draft':
                self.stage(desk,t,ref,body,now,row[0])
            elif body.get('screen')=='bet':
                prior=self.db.execute('SELECT desk,session,round,version,chips,error FROM hk_drafts WHERE ref=?',(ref,)).fetchone()
                if body.get('session')!=t.session or body.get('round')!=t.round:
                    raise ValueError('局号已变化')
                version=body.get('versionDraft')
                same_draft=(prior is not None and type(version) is int
                            and tuple(prior[:4])==(desk,t.session,t.round,version))
                try:
                    if ref not in t.stakes:
                        if not same_draft:
                            raise ValueError('筹码已变化，请核对后确认')
                        if prior[5]:raise ValueError(prior[5])
                        bets={}
                        for chip in json.loads(prior[4]):
                            bets[chip['key']]=bets.get(chip['key'],0)+chip['value']
                        if not bets or bets!=body.get('bets'):
                            raise ValueError('筹码已变化，请核对后确认')
                    hall_ledger.reserve(self.db,ref,member,t,desk,body,now,self.game)
                except ValueError as exc:
                    if ref not in t.stakes and same_draft:
                        with hall_ledger.write(self.db):
                            # Reject only the submitted revision. A delayed confirm
                            # must not suppress a newer draft at the cutoff.
                            self.db.execute("UPDATE hk_drafts SET error=? WHERE ref=? AND desk=? AND session=? AND round=? AND version=?",
                                            (str(exc),ref,desk,t.session,t.round,version))
                    raise
                self.seat(t,ref,now)
                t.stakes[ref]=dict(body['bets'])
                with hall_ledger.write(self.db):
                    self.db.execute("UPDATE hk_drafts SET chips='[]' WHERE ref=? AND desk=? AND session=? AND round=?",(ref,desk,t.session,t.round))
            elif body.get('screen')=='done':
                if body.get('round')!=t.round or body.get('phase')!=t.phase or ref not in t.players or not t.can_squeeze(ref) or now>=t.deadline:
                    raise ValueError('当前没有可完成的咪牌回合')
                t.mark_done(ref)
                self.save(desk,t,now)
            elif body.get('screen')!='desk':raise ValueError('请求无效')
            self.seat(t,ref,now)
            if t.phase=='result':self.record_result(desk,t,now)
            state=t.snapshot(ref,now)
            draft=self.db.execute('SELECT version,chips,error FROM hk_drafts WHERE ref=? AND desk=? AND session=? AND round=?',(ref,desk,t.session,t.round)).fetchone()
            state['draftVersion'],state['draftChips'],state['draftError']=(draft[0],json.loads(draft[1]),draft[2]) if draft else (0,[],'')
            sim=self.robots.desks[desk]
            state['botSeats']=len(sim.players)
            state['publicBets']['bots']=sim.public_bets(None)['bots'] if self.robots.hands.get(desk)==(t.session,t.round) else {}
            state['balance']=self.db.execute('SELECT available FROM hk_sessions WHERE ref=?',(ref,)).fetchone()[0]/100
            return dict(state=state)

