import {layoutRoad, makeStreaks, deriveRoad, roadViewport} from './roads.js';

const $ = selector => document.querySelector(selector);
const marketButtons = [...document.querySelectorAll('[data-bet]')];
const format = value => Number(value).toLocaleString('en-US');
const names = {P:'閒', B:'莊', T:'和'};
const groups = {player:['P', 0, '閒家咪牌'], banker:['B', 0, '莊家咪牌'],
  playerThird:['P', 2, '閒家補牌'], bankerThird:['B', 2, '莊家補牌']};
const phases = ['betting', 'deal', 'player', 'banker', 'playerThird', 'bankerThird', 'result'];
const chips = [100, 500, 1000, 5000, 10000, 50000];
const initialDeal = [['P',0,900],['B',0,1500],['P',1,2100],['B',1,2700]];
const shoePoint = [589,638];
const discardPoint = [79,665];
const reference = $('.reference');
const frame = $('#squeeze');
let state;
let connected = false;
let ends = 0;
let selected = chips[0];
let drafts = [];
let confirmedPending = false;
let frameKey = '';
let finishedKey = '';
let sendingDone = false;
let historyKey = '';
let handKey = '';
let syncedAt = 0;
let flightRound = 0;
const flown = new Set();

function draftsByMarket() {
  return drafts.reduce((bets, {key,value}) => ({...bets, [key]:(bets[key] || 0) + value}), {});
}

const sum = map => Object.values(map).reduce((value, next) => value + next, 0);
const phaseKey = value => value.round + ':' + value.phase;
const isBetting = () => connected && state?.phase === 'betting' && performance.now() < ends;
const phaseElapsed = () => state ? state.elapsed + performance.now() - syncedAt : 0;

function marketState() {
  const confirmed = state?.confirmed || {};
  const placed = Object.keys(confirmed).length > 0;
  const bets = placed ? confirmed : draftsByMarket();
  const editable = isBetting() && !placed && !confirmedPending;
  marketButtons.forEach(button => {
    button.disabled = !editable;
    const key = button.dataset.bet;
    button.querySelector('output').textContent = bets[key] ? format(bets[key]) : '';
    button.toggleAttribute('data-placed',Boolean(bets[key]));
    const result = state?.outcome;
    button.toggleAttribute('data-win', Boolean(result && (result.result === key ||
      (key === 'BP' && result.bankerPair) || (key === 'PP' && result.playerPair) ||
      (key === 'S6' && result.result === 'B' && result.B === 6))));
  });
  document.querySelectorAll('[data-chip]').forEach(button => {
    button.disabled = !editable;
    button.setAttribute('aria-pressed', String(Number(button.dataset.chip) === selected));
  });
  $('#chip-prev').disabled = $('#chip-next').disabled = !editable;
  $('#undo').disabled = $('#clear').disabled = $('#confirm').disabled = !editable || !drafts.length;
  $('#stake').textContent = format(sum(bets));
  if (state) $('#balance').textContent = format(state.balance);
}

function roadBoard(type, entries, columns) {
  const cells = new Map(entries.map(entry => [`${entry.row}:${entry.column}`, entry]));
  const latest = entries.at(-1);
  const start = roadViewport(entries,columns);
  const grid = document.createElement('div');
  grid.className = 'road-grid';
  grid.style.setProperty('--cols', columns);
  for (let row = 0; row < 6; row++) {
    for (let column = start; column < start + columns; column++) {
      const cell = document.createElement('span');
      cell.className = 'road-cell';
      const entry = cells.get(`${row}:${column}`);
      if (entry) {
        if (entry === latest) cell.dataset.latest = '';
        cell.dataset.column = column;
        cell.dataset.row = row;
        const mark = document.createElement('span');
        mark.className = 'mark ' + entry.result + ' ' + type;
        if (type === 'beads') mark.textContent = names[entry.result];
        if (entry.ties && type === 'big') {
          mark.innerHTML = '<span class="tie">' + (entry.ties > 1 ? '<b>' + entry.ties + '</b>' : '') + '</span>';
        }
        if (entry.bankerPair) mark.insertAdjacentHTML('beforeend','<i class="bp"></i>');
        if (entry.playerPair) mark.insertAdjacentHTML('beforeend','<i class="pp"></i>');
        const label = names[entry.result] || (entry.result === 'R' ? '紅' : '藍');
        const tieInfo = entry.ties ? (entry.result === 'T' ? `和 ${entry.ties} 局` : `${label}、附帶 ${entry.ties} 局和`) : label;
        mark.title = [tieInfo,entry.bankerPair && '莊對',entry.playerPair && '閒對'].filter(Boolean).join('、');
        mark.setAttribute('aria-label',mark.title);
        mark.setAttribute('role','img');
        cell.append(mark);
      }
      grid.append(cell);
    }
  }
  $(`[data-road="${type}"]`).replaceChildren(grid);
}

function renderRoads(history) {
  const key = `${state?.shoe || 0}:${history.length}`;
  if (key === historyKey) return;
  historyKey = key;
  roadBoard('big',layoutRoad(history),25);
  roadBoard('beads',history.map((row,index) => ({...row,row:index % 6,column:Math.floor(index / 6)})),9);
  const streaks = makeStreaks(history);
  ['eye','small','roach'].forEach((type,index) => roadBoard(type,layoutRoad(deriveRoad(streaks,index + 1)),
    type === 'eye' ? 32 : 16));
  const counts = ['B','P','T'].map(side => `<span class="${side}">${names[side]} ${history.filter(record => record.result === side).length}</span>`);
  counts.push(`<span>莊對 ${history.filter(record => record.bankerPair).length}</span>`,
    `<span>閒對 ${history.filter(record => record.playerPair).length}</span>`, `<span>局 ${history.length}</span>`);
  $('#tally').innerHTML = counts.join('');
}

function handPoints(cards) {
  return cards.reduce((value, card) => {
    const rank = card.slice(0,-1);
    return value + (rank === 'A' ? 1 : Number(rank) || 0);
  },0) % 10;
}

function flyCard(slot, point, incoming, delay = 0) {
  if (!slot || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const stage = reference.getBoundingClientRect();
  const rect = slot.getBoundingClientRect();
  const x = rect.left - stage.left;
  const y = rect.top - stage.top;
  const dx = point[0] * stage.width / 665 - x - rect.width / 2;
  const dy = point[1] * stage.height / 1280 - y - rect.height / 2;
  const card = document.createElement('span');
  card.className = 'flying-card';
  const third = slot.classList.contains('third');
  card.classList.toggle('is-third',third);
  Object.assign(card.style,{left:`${x}px`,top:`${y}px`,width:`${rect.width}px`,height:`${rect.height}px`});
  if (!incoming && slot.querySelector('img')) card.append(slot.querySelector('img').cloneNode(true));
  if (incoming) slot.dataset.inFlight = '';
  $('.card-flights').append(card);
  const shoeAngle = third ? 65 : -26;
  const stacked = {transform:`translate(${dx}px,${dy}px) rotate(${incoming ? shoeAngle : 12}deg) scale(.58)`,opacity:incoming ? 1 : .25};
  const placed = {transform:'translate(0,0) rotate(0) scale(1)',opacity:1};
  const animation = card.animate(incoming ? [stacked,placed] : [placed,stacked],{
    duration:incoming ? 370 : 380,delay,fill:'both',easing:'cubic-bezier(.22,.62,.3,1)'
  });
  if (!incoming) setTimeout(() => { slot.parentElement.style.visibility = 'hidden'; },delay);
  animation.finished.catch(() => {}).finally(() => {
    card.remove();
    delete slot.dataset.inFlight;
  });
}

const slotAt = (side, index) => $(`#cards-${side}`).children[index]?.firstElementChild;

function showFlights(elapsed, dealShown) {
  if (!state) return;
  if (state.round !== flightRound) {
    flightRound = state.round;
    flown.clear();
    $('.card-flights').replaceChildren();
  }
  if (state.phase === 'deal') {
    for (const [side,index,time] of dealShown) {
      const key = side + index;
      if (flown.has(key)) continue;
      flown.add(key);
      if (elapsed - time < 500) flyCard(slotAt(side,index),shoePoint,true);
    }
  }
  if (groups[state.phase]?.[1] === 2 && !flown.has(state.phase)) {
    flown.add(state.phase);
    if (elapsed < 650) flyCard(slotAt(groups[state.phase][0],2),shoePoint,true);
  }
  if (state.phase === 'result' && elapsed >= 6100 && !flown.has('discard')) {
    flown.add('discard');
    let order = 0;
    for (const side of ['P','B']) {
      for (let i = 0; i < state.open[side].length; i++) flyCard(slotAt(side,i),discardPoint,false,order++ * 80);
    }
  }
}

function renderHands() {
  const opened = {P:[...(state?.open.P || [])], B:[...(state?.open.B || [])]};
  const active = groups[state?.phase];
  const localDone = state && (finishedKey === phaseKey(state) || state.done);
  if (active && localDone) opened[active[0]].push(...state.squeeze);
  const elapsed = phaseElapsed();
  const lifted = Boolean(active && state.canSqueeze && !localDone && (active[1] === 0 || elapsed >= 540));
  reference.dataset.layout = !state || state.phase === 'betting' ? 'betting' : lifted ? 'squeeze' : 'hands';
  const elapsedDeal = initialDeal.filter(([, , time]) => time <= elapsed);
  const revealed = state?.phase === 'betting' || !state ? [] : state.phase === 'deal' ? elapsedDeal : initialDeal;
  const key = JSON.stringify([opened, active?.[0],active?.[1],lifted,revealed,!!frame.contentWindow?.tableCards]);
  if (handKey === key) { showFlights(elapsed,revealed); return; }
  handKey = key;
  for (const side of ['P','B']) {
    const area = $(`#cards-${side}`);
    area.replaceChildren();
    const count = revealed.filter(([card]) => card === side).length;
    for (let index = 0; index < 3; index++) {
      const unit = document.createElement('span');
      unit.className = 'card-unit';
      const card = document.createElement('span');
      const value = opened[side][index];
      const face = value && frame.contentWindow?.tableCards;
      const inHand = lifted && side === active[0] && index >= active[1] && index < active[1] + state.squeeze.length;
      const back = !value && !inHand && (index < count || (active?.[0] === side && index === active?.[1] && index === 2));
      card.className = 'card' + (index === 2 ? ' third' : '') + (value ? ' face' : back ? ' back' : '');
      if (face) {
        const image = document.createElement('img');
        image.alt = value;
        image.src = face.face(value);
        card.append(image);
      } else if (value) {
        const label = document.createElement('b');
        label.className = 'fallback' + (/[♥♦]$/.test(value) ? ' red-suit' : '');
        label.textContent = value;
        card.append(label);
      }
      const caption = document.createElement('span');
      caption.className = 'card-value' + (value && /[♥♦]$/.test(value) ? ' red-suit' : '');
      caption.setAttribute('aria-hidden','true');
      caption.textContent = value || '';
      unit.append(card,caption);
      area.append(unit);
    }
    $(`#points-${side}`).textContent = opened[side].length ? handPoints(opened[side]) : '–';
  }
  showFlights(elapsed,revealed);
}

function renderOutcome(outcome) {
  for (const side of ['P','B']) {
    const hand = $(`#hand-${side}`);
    const label = hand.querySelector('.hand-result');
    const result = !outcome ? '' : outcome.result === 'T' ? 'tie' : outcome.result === side ? 'won' : 'lost';
    const message = {won:'勝', lost:'負', tie:'和局'}[result] || '';
    if (result) hand.dataset.result = result;
    else delete hand.dataset.result;
    if (label.textContent !== message) label.textContent = message;
  }
}

async function reportDone() {
  if (sendingDone || !state || finishedKey !== phaseKey(state) || state.done) return;
  const {round,phase} = state;
  sendingDone = true;
  try { await request('/api/done', {round,phase}); }
  catch { /* The next state poll retries a lost completion. */ }
  finally { sendingDone = false; }
}

function syncSqueeze() {
  const group = groups[state?.phase];
  const zone = $('#squeeze-zone');
  const key = state ? phaseKey(state) : '';
  const complete = state?.done || finishedKey === key;
  zone.hidden = !state?.canSqueeze || !group || complete || (group[1] === 2 && phaseElapsed() < 540);
  if (zone.hidden) return;
  $('#squeeze-title').textContent = group[2];
  if (frameKey === key || !frame.contentWindow?.tableCards) return;
  const api = frame.contentWindow.tableCards;
  api.ready.then(() => {
    if (!state?.canSqueeze || phaseKey(state) !== key || frameKey === key || state.done) return;
    frameKey = key;
    api.start(state.squeeze, () => {
      if (!state || phaseKey(state) !== key) return;
      finishedKey = key;
      renderHands();
      renderPhase();
      syncSqueeze();
      void reportDone();
    });
  });
}

function renderPhase() {
  const betting = isBetting();
  const waiting = state.canSqueeze && (state.done || finishedKey === phaseKey(state));
  const label = state.phase === 'betting' ? (betting ? '開始下注' : '停止下注') : state.phase === 'deal' ?
    (phaseElapsed() < initialDeal[0][2] ? '停止下注' : '開始發牌') :
    state.outcome ? (state.outcome.result === 'T' ? '開和' : names[state.outcome.result] + '家勝') :
    state.canSqueeze ? (waiting ? '等待同桌' : groups[state.phase][2]) :
      ({player:'閒家開牌',banker:'莊家開牌',playerThird:'閒家補牌',bankerThird:'莊家補牌'})[state.phase];
  if ($('#phase').textContent !== label) $('#phase').textContent = label;
  const caption = $('#clock-caption');
  if (caption.textContent !== label) {
    caption.textContent = label;
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      $('.center-clock').animate([{scale:.85,opacity:.7},{scale:1.06,opacity:1},{scale:1}],{duration:260,easing:'ease-out'});
    }
  }
  $('.center-clock').dataset.mode = betting ? 'betting' : label === '停止下注' ? 'sealed' : state.phase;
  $('#clock').hidden = !betting;
  const drawSummary = state.outcome && (Math.max(handPoints(state.open.P.slice(0,2)),handPoints(state.open.B.slice(0,2))) >= 8
    ? '8／9 點例牌 · 不補牌' : ['P','B'].map(side => names[side] + (state.open[side].length === 3 ? '補一張' : '停牌')).join(' · '));
  const last = state.history.at(-1);
  const previousResult = last && `上局${last.result === 'T' ? '和' : names[last.result] + '勝'} · 閒 ${last.P}：莊 ${last.B}`;
  $('#phase-description').textContent = state.phase === 'betting' ? previousResult || '本桌只使用測試積分' :
    state.phase === 'deal' ? (phaseElapsed() < initialDeal[0][2] ? '本局已封盤' : '閒 → 莊 → 閒 → 莊') :
    drawSummary || (waiting ? '你已咪完' : state.canSqueeze ? `請咪${names[groups[state.phase][0]]}牌` : '觀牌');
  $('#shoe').textContent = String(state.shoe);
  $('#round').textContent = String(state.round);
  $('#online').textContent = `${state.online} 人`;
}

function apply(next) {
  if (state && next.session !== state.session) {
    state = undefined;
    drafts = [];
    frameKey = finishedKey = historyKey = handKey = '';
    flightRound = 0;
    $('#notice').textContent = '';
  }
  if (state && (next.round < state.round || (next.round === state.round &&
      phases.indexOf(next.phase) < phases.indexOf(state.phase)))) return;
  if (state && next.round !== state.round) { drafts = []; $('#notice').textContent = ''; }
  if (next.phase !== 'betting' && drafts.length) { drafts = []; $('#notice').textContent = ''; }
  const lastElapsed = state && phaseKey(state) === phaseKey(next) ? phaseElapsed() : 0;
  state = {...next,elapsed:Math.max(next.elapsed,lastElapsed)};
  connected = true;
  syncedAt = performance.now();
  ends = syncedAt + next.remaining;
  renderPhase();
  renderRoads(next.history);
  renderHands();
  renderOutcome(next.outcome);
  syncSqueeze();
  marketState();
}

async function request(path, body) {
  const reply = await fetch(path, body ? {method:'POST', headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {});
  const payload = await reply.json();
  apply(payload.state);
  return payload.error;
}

async function poll() {
  try { await request('/api/state'); void reportDone(); }
  catch {
    connected = false;
    $('#online').textContent = '正在重新連線';
    marketState();
  }
  setTimeout(poll, 550);
}

chips.forEach(value => {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'chip';
  chip.dataset.chip = value;
  chip.setAttribute('aria-label',`選擇 ${format(value)} 籌碼`);
  chip.addEventListener('click', () => { selected = value; marketState(); });
  $('#chips').append(chip);
});

function stepChip(step) {
  selected = chips[(chips.indexOf(selected) + step + chips.length) % chips.length];
  marketState();
}
$('#chip-prev').addEventListener('click', () => stepChip(-1));
$('#chip-next').addEventListener('click', () => stepChip(1));

marketButtons.forEach(button => button.addEventListener('click', () => {
  if (!isBetting()) return;
  if (sum(draftsByMarket()) + selected > Math.min(100000,state.balance)) {
    $('#notice').textContent = '超出桌限或測試積分餘額。';
    return;
  }
  drafts.push({key:button.dataset.bet,value:selected});
  $('#notice').textContent = '';
  marketState();
}));
$('#undo').addEventListener('click', () => { drafts.pop(); marketState(); });
$('#clear').addEventListener('click', () => { drafts = []; marketState(); });
$('#confirm').addEventListener('click', async () => {
  if (!isBetting() || confirmedPending) return;
  confirmedPending = true;
  marketState();
  try {
    const error = await request('/api/bet', {round:state.round,bets:draftsByMarket()});
    $('#notice').textContent = error || '本局下注已確認。';
    if (!error) drafts = [];
  } catch { $('#notice').textContent = '連線中斷，正在確認本局狀態。'; }
  finally { confirmedPending = false; marketState(); }
});

frame.addEventListener('load', () => {
  frame.contentWindow?.tableCards?.ready.then(() => { handKey = ''; renderHands(); syncSqueeze(); });
});
addEventListener('resize', () => renderRoads(state?.history || []));
setInterval(() => {
  if (!state) return;
  const seconds = Math.max(0, Math.ceil((ends - performance.now()) / 1000));
  $('#clock').textContent = String(seconds).padStart(2,'0');
  if (state.phase === 'betting' || state.phase === 'deal') renderPhase();
  if (state.phase === 'deal' || state.phase === 'result' || groups[state.phase]?.[1] === 2) renderHands();
  if (groups[state.phase]?.[1] === 2) syncSqueeze();
  if (!seconds && state.phase === 'betting') marketState();
},110);
renderRoads([]);
renderHands();
void poll();
