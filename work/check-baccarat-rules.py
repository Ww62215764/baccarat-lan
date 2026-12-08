from pathlib import Path
from math import isclose
from random import Random
from runpy import run_path
from unittest.mock import patch


src = run_path(str(Path(__file__).with_name('baccarat-lan.py')))
Table = src['Table']
banker_draws, deal, score, returns = (src[name] for name in ('banker_draws', 'deal_hand', 'score', 'returns'))
expected = ({*range(10)}, {*range(10)}, {*range(10)}, {0,1,2,3,4,5,6,7,9}, {2,3,4,5,6,7}, {4,5,6,7}, {6,7}, set())
for banker, allowed in enumerate(expected):
    assert banker_draws(banker, None) == (banker <= 5)
    for third in range(10):
        assert banker_draws(banker, third) == (third in allowed)

def from_cards(*cards):
    return deal(iter(cards).__next__)

assert from_cards('4♠', '2♥', '4♦', 'A♣') == {'P': ['4♠', '4♦'], 'B': ['2♥', 'A♣']}
assert from_cards('2♠', '4♥', '2♦', 'A♣', '8♠') == {'P': ['2♠', '2♦', '8♠'], 'B': ['4♥', 'A♣']}
both_draw = ['A♦','2♣','2♦','3♣','4♦','6♥']
assert from_cards(*both_draw) == {'P': ['A♦','2♦','4♦'], 'B': ['2♣','3♣','6♥']}
tie = {'P':['3♣','3♠'], 'B':['4♣','2♠']}
assert returns({'P':100,'B':100,'T':100,'PP':100}, tie, score(tie)) == 2300
for hand, multiplier in (({'P':['3♣','2♠'], 'B':['4♣','2♠']},13),
                         ({'P':['3♣','2♠','K♥'], 'B':['4♣','A♠','A♥']},21)):
    assert returns({'B':100,'S6':100},hand,score(hand)) == 150 + 100 * multiplier

def open_table():
    table = Table(lambda: 0)
    table.advance(table.deadline)
    assert table.phase == 'betting' and isclose(table.deadline - table.since, 30, rel_tol=0, abs_tol=1e-9)
    return table

table = open_table()
table.shoe = ['K♥'] * 30 + both_draw[::-1]
a = table.visit(None,0)
b = table.visit(None,0)
c = table.visit(None,0)
d = table.visit(None,0)
assert a != b
assert table.bet(a,{'round':1,'bets':{'P':100}}) is None
assert table.bet(a,{'round':1,'bets':{'P':100}}) is None
assert table.players[a]['balance'] == 88700 and table.players[b]['balance'] == 88800
assert table.bet(b,{'round':1,'bets':{'B':100}}) is None
assert table.bet(c,{'round':1,'bets':{'PP':100}}) is None
assert table.bet(d,{'round':1,'bets':{'P':100}}) is None
for i in range(2):
    table.advance(table.deadline)
assert table.phase == 'player'
assert all(table.snapshot(player,table.since)['net'] is None for player in (a,b,c,d))
assert table.bet(b,{'round':1,'bets':{'B':100}}) is None
assert table.bet(b,{'round':1,'bets':{'P':100}})
for phase in ('player','banker','playerThird','bankerThird'):
    now = table.since + 1.5
    table.visit(a,now)
    table.visit(b,now)
    table.visit(c,now)
    table.visit(d,now)
    assert table.phase == phase
    player_phase = phase.startswith('player')
    active, other = (a,b) if player_phase else (b,a)
    assert len(table.snapshot(active,now)['squeeze']) == (1 if phase.endswith('Third') else 2)
    assert table.snapshot(other,now)['squeeze'] == [] and not table.can_squeeze(other)
    assert table.snapshot(c,now)['squeeze'] == [] and not table.snapshot(c,now)['canSqueeze']
    table.done.add(active)
    if player_phase:
        assert table.snapshot(d,now)['squeeze'] == table.snapshot(a,now)['squeeze']
        table.advance(now)
        assert table.phase == phase
        table.done.add(d)
    table.advance(now)
assert table.phase == 'result' and len(table.history) == 1
assert [table.players[token]['balance'] for token in (a,b,c,d)] == [88900,88700,88700,88900]
assert [table.snapshot(token,table.since)['net'] for token in (a,b,c,d)] == [100,-100,-100,100]
table.advance(table.since + 2)
assert len(table.history) == 1
unbet = open_table()
viewer = unbet.visit(None,0)
unbet.shoe = ['K♥'] * 30 + both_draw[::-1]
for _ in range(2):
    unbet.advance(unbet.deadline)
for phase in ('player','banker','playerThird','bankerThird'):
    assert unbet.phase == phase
    unbet.visit(viewer,unbet.since + 1.6)
    unbet.advance(unbet.since + 1.6)
assert unbet.phase == 'result'
assert unbet.snapshot(viewer,unbet.since)['net'] is None
print('Passed the banker draw matrix, naturals, interleaved deal, both supplement cards, ties, pairs, lucky six, two-player gating, late bets and settlement.')

t = Table(lambda: 100)
token = t.visit(None, 101)
timing = src['SHOE_TIMING']
marker = src['CUT_CARD']
assert t.phase == 'shoePrep' and t.since == 100
depth = t.shoe.index(marker)
assert 12 <= depth <= 50 and len(t.shoe) == 417
assert all(t.shoe.count(rank+suit) == 8 for rank in src['RANKS'] for suit in src['SUITS'])
assert t.bet(token, {'round':1,'bets':{'P':100}})
for n in range(9):
    now = 100 + (timing['burnAt'] + n * timing['burnStep'] + 1) / 1000
    t.advance(now)
    t.advance(now)
    snapshot = t.snapshot(token,now)
    assert t.burned == n and len(t.shoe) == 417-n
    assert not snapshot['history'] and snapshot['open'] == {'P':[],'B':[]} and not snapshot['squeeze']
    assert snapshot['markerAt'] is None and not snapshot['tail']
t.advance(t.deadline)
assert len(t.shoe) == 409 and t.shoe.index(marker) == depth and t.round == 1

# Play consecutive shoes through the normal state machine with a repeatable shuffle.
with patch.object(src['random'], 'SystemRandom', return_value=Random(2026)):
    table = Table(lambda: 0)
    depths = set()
    for shoe_number in range(1, 257):
        assert table.phase == 'shoePrep' and table.shoe_number == shoe_number
        assert table.shoe.count(marker) == 1
        depth = table.shoe.index(marker)
        assert 12 <= depth <= 50
        depths.add(depth)
        while table.shoe_number == shoe_number:
            if marker in table.shoe:
                assert table.shoe.index(marker) == depth and not table.tail
            if table.phase == 'result':
                assert table.tail == (marker not in table.shoe)
            table.advance(table.deadline)
    assert depths == set(range(12, 51))
print('Passed 256 complete shoes with all 39 cut-card depths, tail-hand settlement and automatic rollover.')

# The marker never enters a hand. It can precede any initial or supplement card.
for cards in (both_draw, ['3♣','2♣','3♦','A♥','K♦']):
    for slot in range(len(cards)):
        t = open_table()
        viewer = t.visit(None,t.since)
        draws = list(cards)
        draws.insert(slot,marker)
        t.shoe = ['K♣'] * 12 + draws[::-1]
        assert t.bet(viewer, {'round':1,'bets':{'P':100}}) is None
        t.advance(t.deadline)
        assert t.hand == from_cards(*cards) and len(t.shoe) == 12
        phase = 'deal' if slot < 4 else 'playerThird' if slot == 4 and len(t.hand['P']) == 3 else 'bankerThird'
        assert t.marker_phase == phase and t.marker_at == (900+600*slot if slot<4 else 0)
        while t.phase != phase:
            assert t.snapshot(viewer,t.since)['markerAt'] is None and not t.tail
            t.advance(t.deadline)
        t.advance(t.since + (t.marker_at + 1)/1000)
        assert t.tail
        while t.phase != 'result':
            t.advance(t.deadline)
        assert t.tail and t.history == [score(t.hand)] and t.shoe_number == 1
        balance = t.players[viewer]['balance']
        t.advance(t.deadline)
        assert t.phase == 'shoePrep' and t.round == 2 and t.shoe_number == 2 and not t.history
        t.advance(t.deadline)
        assert t.round == 2 and not t.stakes and t.players[viewer]['balance'] == balance
        assert t.phase == 'betting' and isclose(t.deadline - t.since, 30, rel_tol=0, abs_tol=1e-9)

# A marker resting on top after a completed hand is drawn on the following hand.
t = open_table()
t.shoe = ['K♣'] * 12 + [marker] + list(reversed(['4♣','A♣','4♥','A♥']))
t.advance(t.deadline)
assert t.shoe[-1] is marker and t.marker_phase is None
while t.phase != 'betting':
    t.advance(t.deadline)
assert t.shoe_number == 1 and t.round == 2
t.advance(t.deadline)
assert t.marker_phase == 'deal' and t.marker_at == 900
print('Passed eight-deck shuffle, eight timed burns, marker in every deal slot, tail settlement and per-shoe history rollover.')

# A new seat uses the shared deadline, including a request arriving exactly at close.
t = Table(lambda: 0)
t.visit(None, 0)
t.advance(t.deadline)
close = t.deadline
last_bettor = t.visit(None, close - .001)
t.advance(close - .001)
assert t.snapshot(last_bettor, close - .001)['remaining'] == 1 and t.deadline == close
assert t.bet(last_bettor, {'round':t.round,'bets':{'P':100}}) is None
at_close = t.visit(None, close)
t.advance(close)
assert t.phase == 'deal' and t.bet(at_close, {'round':t.round,'bets':{'P':100}})
assert t.snapshot(at_close, close)['balance'] == 88800
t.advance(t.deadline)
assert t.visit(last_bettor,t.since) == last_bettor and t.can_squeeze(last_bettor)
assert t.snapshot(at_close,t.since)['squeeze'] == [] and not t.can_squeeze(at_close)
print('Passed the exact shared betting cutoff for late arrivals and restored the returning bettor on their side.')

# The phone can stop polling while the other hand opens. A spectator must
# neither skip a confirmed seat's turn nor keep the round waiting past its limit.
t = open_table()
bankers = [t.visit(None,t.since) for _ in range(2)]
watcher = t.visit(None,t.since)
for seat in bankers:
    assert t.bet(seat, {'round':t.round,'bets':{'B':100}}) is None
t.shoe = ['K♥'] * 30 + both_draw[::-1]
t.advance(t.deadline)
t.advance(t.deadline)
t.advance(t.since + 1.6)
for phase in ('banker','bankerThird'):
    start = t.since
    end = t.deadline
    assert t.phase == phase
    t.visit(watcher, start + 9)
    t.advance(start + 9)
    assert t.phase == phase, 'a gap in polling cancelled the confirmed banker turn'
    for seat in bankers:
        assert t.snapshot(seat,start + 9)['canSqueeze']
    t.done.add(bankers[0])
    t.advance(end - .01)
    assert t.phase == phase, 'one banker completed the other banker’s turn'
    t.advance(end)
    if phase == 'banker':
        assert t.phase == 'playerThird'
        t.advance(t.since + 1.6)
assert t.phase == 'result' and len(t.history) == 1
print('Passed banker and supplement reservations across a missing heartbeat, multiple bettors and expiry.')
