"""Company-wallet binding for overseas hall sessions."""
import hashlib
import json
import logging
import re
import secrets
import threading
import time
import weakref
import hall_ledger

release_log=logging.getLogger('wallet.release')
release_log.setLevel(logging.INFO)
if not release_log.hasHandlers():
    release_log.addHandler(logging.StreamHandler())

class Wallet:
    def __init__(self,tables,send):
        self.tables=tables
        self.db=tables.db
        self.send=send
        self.views={}
        self._member_locks=weakref.WeakValueDictionary()
        self._locks_guard=threading.Lock()

    def credit(self,member,ref,receipt):
        original=json.loads(receipt)
        if original.get('member')!=member or original.get('ref')!=ref:
            raise ValueError('回执与原单不符')
        result=self.send(receipt.encode())
        with self.tables.lock:hall_ledger.acknowledge(self.db,ref,member,result)
        return result

    def pending(self,member):
        with self.tables.lock:
            return self.db.execute('SELECT ref,receipt FROM hk_sessions WHERE member=? AND ack IS NULL AND receipt IS NOT NULL',(member,)).fetchone()

    def _attach(self,member,ref,held):
        # Caller holds tables.lock. A different local session still awaiting
        # confirmation must not be credited or displaced by this request.
        if self.db.execute('SELECT 1 FROM hk_sessions WHERE member=? AND ref<>? AND ack IS NULL',(member,ref)).fetchone():
            raise ValueError('上一场需要核对')
        hall_ledger.attach(self.db,ref,member,held)

    def reconcile(self,member,state):
        # A status read never initiates a transfer. Only replay a sealed receipt
        # the company already lists as closed, to fetch the same acknowledgement.
        if 'active' not in state or state['active'] not in ('',None) or not state.get('latest'):
            return
        try:
            pending=self.pending(member)
            if pending and pending[0]==state['latest']:
                self.credit(member,pending[0],pending[1])
        except Exception as exc:
            # The original company balance was verified. A lost or mismatched
            # acknowledgement must not hide it or invalidate a valid login.
            release_log.warning('hall_ack_pending error=%s',type(exc).__name__)

    def handle(self,body):
        action=body.get('action')
        if action=='view':
            with self.tables.lock:
                session=self.views.get(body.get('key',''))
                if not session or session[2]<=time.monotonic():raise PermissionError()
                # A spectator key never carries an order. Ignore all client-provided
                # identity, money and reference fields when routing the snapshot.
                if session[1] is None:
                    return self.tables.observe(body,session[3])
                return self.tables.view(session[0],session[1],body)
        member=body.get('member')
        token=body.get('token')
        if (not isinstance(member,str) or not re.fullmatch(r'[1-9][0-9]{0,9}',member) or int(member)>2147483647
                or not isinstance(token,str) or not re.fullmatch(r'[!-~]{1,1024}',token)):raise PermissionError()
        ref=body.get('ref','')
        if action not in ('state','release','open'):raise ValueError('请求无效')
        if action!='state' and not re.fullmatch(r'BA[0-9a-f]{30}',ref):raise ValueError('无效原单')
        # Keep a strong reference while waiting or operating. Do not hold the
        # shared table lock across company I/O or block other members' requests.
        with self._locks_guard:
            gate=self._member_locks.setdefault(member,threading.Lock())
        with gate:
            return self._handle_order(body,action,member,token,ref)

    def _visit(self,member,state):
        # Called only after a signed company state read. No hold, session row,
        # draft, credit, or recovery marker is created for this ticket.
        with self.tables.lock:
            now=time.monotonic()
            existing=[]
            for k,v in list(self.views.items()):
                if v[2]<=now:del self.views[k]
                elif v[0]==member and v[1] is None:existing.append((v[2],k))
            for _,k in sorted(existing)[:-3]:del self.views[k]
            key=secrets.token_urlsafe(32)
            minor=state['balance']
            self.views[key]=(member,None,now+1800,minor)
            state.update(viewer=key,visitOnly=True,available=minor)
        return state

    def _handle_order(self,body,action,member,token,ref):
        payload=dict(version=2,ledger='company',region='overseas',member=member,ref=ref,
                     previous=body.get('previous',''),op='open' if action=='open' else 'state',
                     tokenDigest=hashlib.sha256(token.encode()).hexdigest())
        def signed(op):
            state=self.send(json.dumps(dict(payload,op=op),separators=(',',':')).encode(),token)
            if state.get('member')!=member:raise PermissionError()
            state.pop('viewer',None)
            state.pop('visitOnly',None)
            return state
        if action=='open':
            pending=self.pending(member)
            if pending:
                state=signed('state')
                if 'active' not in state or pending[0]!=(state['active'] or state.get('latest')):raise ValueError('上一场需要核对')
                self.credit(member,pending[0],pending[1])
        started=time.monotonic()
        state=signed(payload['op'])
        verified=time.monotonic()
        if action=='state':
            if (body.get('visitIfEmpty') is True and state.get('active','?') in ('',None)
                    and type(state.get('held')) is int and state['held']==0
                    and type(state.get('balance')) is int and 0<=state['balance']<100):
                return self._visit(member,state)
            self.reconcile(member,state)
        with self.tables.lock:
            if action=='release':
                acquired=time.monotonic()
                if ref not in (state.get('active'),state.get('latest')):raise ValueError('原单与公司状态不符')
                order=self.db.execute('SELECT receipt,ack FROM hk_sessions WHERE member=? AND ref=?',(member,ref)).fetchone()
                if order and order[1] is not None:
                    if state.get('active')==ref:raise ValueError('原单与公司状态不符')
                    return state
                if state.get('active')!=ref:
                    if 'active' not in state or state['active'] not in ('',None) or not order or not order[0]:
                        raise ValueError('原单与公司状态不符')
                elif not order:
                    self._attach(member,ref,state['held'])
                receipt=hall_ledger.seal(self.db,ref,member)
            elif state.get('active'):
                if not self.db.execute('SELECT 1 FROM hk_sessions WHERE ref=? AND member=?',(state['active'],member)).fetchone():
                    self._attach(member,state['active'],state['held'])
                row=self.db.execute('SELECT receipt,available FROM hk_sessions WHERE ref=? AND member=?',(state['active'],member)).fetchone()
                if row and not row[0]:
                    key=secrets.token_urlsafe(32)
                    now=time.monotonic()
                    for k,v in list(self.views.items()):
                        if v[2]<=now:del self.views[k]
                    self.views[key]=(member,state['active'],now+1800)
                    state['viewer']=key
                    if row:state['available']=row[1]
        if action=='release':
            sealed=time.monotonic()
            result=self.credit(member,ref,receipt)
            release_log.info('wallet_release ref=%s verify_ms=%.0f lock_wait_ms=%.0f seal_ms=%.0f credit_ack_ms=%.0f',ref,
                         (verified-started)*1000,(acquired-verified)*1000,(sealed-acquired)*1000,(time.monotonic()-sealed)*1000)
            if state.get('active') in ('',None,ref):
                state.update(active='',latest=ref)
            state['balance']=result['availableMinor']
        return state

