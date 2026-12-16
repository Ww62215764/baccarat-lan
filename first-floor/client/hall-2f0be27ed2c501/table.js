const deskId=new URLSearchParams(location.search).get('table');
const deskNumber=Number(deskId?.slice(1));
if(!/^B\d{3}$/.test(deskId)||deskNumber<1||deskNumber>108) throw Error('桌号无效');
document.querySelector('.desk-number').textContent=deskId;
const deskTimeout = 4500;
// Abort the bridge fetch as well as our wait. An aborted write is reconciled
// through a fresh desk snapshot; a timeout must never resend the wager.
async function readDesk(params, controller = new AbortController()) {
  const {signal} = controller;
  const timeout = setTimeout(() => controller.abort(),deskTimeout);
  let onAbort;
  try {
    const aborted = new Promise((_,reject) => {
      onAbort = () => reject(new DOMException('桌況已過期','AbortError'));
      signal.addEventListener('abort',onAbort,{once:true});
    });
    const sentAt = performance.now();
    const payload = await Promise.race([aborted,parent.bjlObserved.read(window,params,signal)]);
    if (signal.aborted || performance.now() - sentAt >= deskTimeout) {
      throw new DOMException('桌況已過期','AbortError');
    }
    return {payload,sentAt};
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort',onAbort);
  }
}
let limits=parent.bjlObserved.limits(window,deskNumber);
while (!Array.isArray(limits)) {
  try {
    const {payload}=await readDesk({screen:'desk',number:deskNumber});
    limits=payload.state.limits;
    if (!Array.isArray(limits)) throw Error('缺少桌限');
  } catch (error) {
    if (error.code==='HALL_ENDED'||error.code==='HALL_AUTH') throw error;
    document.querySelector('#clock-caption').textContent='正在重新連線';
    await new Promise(resolve=>setTimeout(resolve,1000));
  }
}
const label=document.querySelector('.desk-limit');
label.dataset.min=limits[0];label.dataset.max=limits[1];
label.querySelector('b').textContent=limits.map(v=>v.toLocaleString('en-US')).join(' – ');
import {layoutRoad, makeStreaks, deriveRoad, roadViewport} from './roads.js';

const $ = selector => document.querySelector(selector);
const tablePorts = $('meta[name="table-upgrade"]').dataset;
const liveTable = new URL('/', location.origin);
if (tablePorts.engine && [tablePorts.from,tablePorts.to,tablePorts.live].includes(location.port)) {
  liveTable.port = tablePorts.engine;
}
const portrait = new URL('./dealer-606.jpg',location.href);
for (const layer of document.querySelectorAll('.dealer-photo img')) layer.src = portrait.href;
$('#dealer-portrait').setAttribute('href', portrait.href);
const hostsLiveFrame = location.port === tablePorts.live && liveTable.origin !== location.origin;
let showingLiveFrame = false;
const marketButtons = [...document.querySelectorAll('[data-bet]')];
const format = value => Number(value).toLocaleString('en-US');
const names = {P:'閒', B:'莊', T:'和'};
const groups = {player:['P', 0, '閒家咪牌'], banker:['B', 0, '莊家咪牌'],
  playerThird:['P', 2, '閒家補牌'], bankerThird:['B', 2, '莊家補牌']};
const phases = ['shoePrep', 'betting', 'deal', 'player', 'banker', 'playerThird', 'bankerThird', 'result'];
const tableMinimum = Number($('.desk-limit').dataset.min || 100);
const tableMaximum = Number($('.desk-limit').dataset.max || 100000);
const denominations = {
  10: [10,50,100,500,1000,5000],
  100: [100,500,1000,5000,10000,50000],
  500: [500,1000,5000,10000,50000,100000],
  1000: [1000,5000,10000,50000,100000,500000]
};
const chips = denominations[tableMinimum].filter(value => value <= tableMaximum);
const initialDeal = [['P',0,540],['B',0,1260],['P',1,1980],['B',1,2700]];
const dealFlightMs = 370;
// Leave the score on the table, then finish the whole pickup inside the seven-second result.
const collectAt = 5550;
const shoePoint = $('#shoe-mouth');
const discardPoint = $('#discard-tray');
const reference = $('.reference');
const frame = $('#squeeze');
const flightLayer = $('.card-flights');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const canAnimate = () => !reduceMotion.matches && !document.hidden;
const arrivalFlights = new Map();
const parkingFromHand = new Set();
let delivery;
let state;
let connected = false;
let syncGeneration = 0;
let pollTimer;
let activePoll;
let ends = 0;
let selected = chips[0];
let drafts = [];
let savingChips = false;
let queuedConfirm;
async function syncChips() {
  if (!state || savingChips) return;
  const generation = syncGeneration;
  savingChips = true;
  marketState();
  try {
    const {payload:result,sentAt} = await readDesk({screen:'draft',number:deskNumber,
      session:state.session,round:state.round,versionDraft:state.draftVersion || 0,
      chips:drafts.map(({key,value})=>({key,value}))});
    if (generation !== syncGeneration || document.hidden) throw new DOMException('請重新同步','AbortError');
    savingChips = false;
    apply(result.state,sentAt);
    const queued = queuedConfirm;
    queuedConfirm = null;
    if (queued && state.session === queued.session && state.round === queued.round &&
        state.draftVersion === result.state.draftVersion &&
        JSON.stringify(draftsByMarket()) === queued.bets && canEditWager()) {
      await confirmBet();
    }
  } catch (error) {
    queuedConfirm = null;
    savingChips = false;
    betMessage = error.message || '正在核對籌碼';
    reconcileWager();
  } finally { marketState(); }
}
let confirmedPending = false;
let frameKey = '';
let deck;
let deckFailures = 0;
const locallyRevealed = new Set();
let finishedKey = '';
let sendingDone = false;
let historyKey = '';
let sixShoe, sixCards = {}, roadNoteTimer;
let handKey = '';
let syncedAt = 0;
let joinedAfterClose = false;
let alreadyShownThrough = -1;
let flightRound = 0;
const flown = new Set();
let betMessage = '';
let exitRequested = false;
function finishExit() {
  if (!exitRequested || !connected || confirmedPending || uncertainBet) return;
  if (Object.keys(state.confirmed).length && !state.outcome) return;
  exitRequested = false;
  void parent.bjlObserved.leave(window);
}
let expiredDraft = false;
let uncertainBet = false;
let reservedRound = '';
let seatTicket;
try { seatTicket = sessionStorage.getItem('baccarat.seat'); } catch { /* Keep the seat in memory. */ }
let reserving = false;
let retrySeatAt = 0;
let settling;
const pointTurns = new Map();
const markets = {P:'閒',B:'莊',T:'和',PP:'閒對',BP:'莊對',S6:'幸運六'};
const audioDesk = createTableAudio();
let resultToAnnounce;

// One local recording bank keeps all players on the same voice and the live shoe online.
function createTableAudio() {
  const hint = $('#audio-hint');
  const Audio = window.AudioContext || window.webkitAudioContext;
  const voices = new Map();
  const noises = new Map();
  const spoken = new Set();
  const effects = new Map();
  let context, bank, decoded, volume, audioRound;
  let lastBetSecond;
  let afterSeal = 0;
  let afterPersonalResult = 0;
  let lastFlip = -Infinity;
  let voiceVersion = 0;
  function available() { return connected && !document.hidden && context?.state === 'running'; }
  function stopSources(set) {
    for (const source of set.keys()) source.stop();
    set.clear();
  }
  function silence() {
    voiceVersion++;
    stopSources(voices);
    stopSources(noises);
    lastBetSecond = undefined;
    afterSeal = 0;
    afterPersonalResult = 0;
    lastFlip = -Infinity;
  }
  function cancelWaitingPeel() {
    for (const [source, cue] of voices) {
      if (cue.clip.startsWith('peel-') && cue.at > context.currentTime) {
        source.stop();
        voices.delete(source);
      }
    }
  }
  function track(source, set, timing, gain) {
    set.set(source,timing);
    source.onended = () => { set.delete(source); source.disconnect(); gain?.disconnect(); };
  }
  function loadVoices() {
    if (decoded) return decoded;
    bank ??= JSON.parse($('#table-voice').textContent);
    const bytes = Uint8Array.from(atob(bank.mp3),c => c.charCodeAt(0));
    decoded = context.decodeAudioData(bytes.buffer).catch(error => { decoded = undefined; throw error; });
    return decoded;
  }
  async function announce(key, ...clips) {
    if (!available() || spoken.has(key)) return;
    spoken.add(key);
    const version = voiceVersion;
    const round = audioRound;
    try {
      const recording = await loadVoices();
      if (version !== voiceVersion || round !== audioRound || !available()) return;
      let at = context.currentTime + .015;
      for (const previous of voices.values()) at = Math.max(at,previous.end + .085);
      if (key.startsWith('deal-')) at = Math.max(at,afterSeal);
      if (key === 'result') at = Math.max(at,afterPersonalResult);
      for (const clip of clips) {
        if (clip.startsWith('peel-') && (state.phase !== key || state.done || finishedKey === phaseKey(state))) continue;
        const [offset, duration] = bank.clips[clip];
        const source = context.createBufferSource();
        source.buffer = recording;
        source.connect(volume);
        track(source,voices,{key,clip,at,end:at+duration});
        source.start(at,offset,duration);
        if (key === 'closed') afterSeal = at + duration + 0.44;
        at += duration + (key === 'result' ? .14 : .085);
      }
    } catch { spoken.delete(key); }
  }
  function currentCue() {
    if (!state || !available()) return;
    if (isBetting()) {
      const left = ends-performance.now();
      if (left <= 1000) void announce('closed','closed');
      else if (left > 5000) void announce('open','open');
    }
    else if (state.canSqueeze && !$('#squeeze-zone').hidden && !$('#squeeze-zone').inert) {
      const [side,index] = groups[state.phase];
      const suffix = side.toLowerCase();
      void announce(state.phase,...(index === 2 ? ['third-'+suffix] : []),'peel-'+suffix);
    }
  }
  function playbackState() {
    hint.hidden = !connected || document.hidden || context.state === 'running';
    if (available()) currentCue();
  }
  function unlock() {
    if (!Audio || document.hidden || showingLiveFrame || (!connected && hostsLiveFrame)) return;
    try {
      if (!context) {
        context = new Audio();
        volume = context.createGain();
        volume.gain.value = .78;
        volume.connect(context.destination);
        context.onstatechange = playbackState;
      }
      // Decode while suspended so the first permitted gesture can start a cue immediately.
      void loadVoices().catch(() => {});
      playbackState();
      // A policy-blocked resume can stay pending. Retry in the trusted gesture itself.
      if (context.state !== 'running') void context.resume().then(playbackState,playbackState);
    } catch { hint.hidden = !connected; }
  }
  function touch(event) {
    if (event.isTrusted && context?.state !== 'running') unlock();
  }
  function listenForGesture(doc) {
    for (const name of ['pointerup','touchend','click','keydown']) {
      doc.addEventListener(name,touch,{capture:true,passive:true});
    }
  }
  listenForGesture(document);

  const personalNotes = {
    win:[[0,659],[.10,831],[.20,988]],
    push:[[0,554],[.095,554]],
    loss:[[0,415],[.085,349]]
  };

  // The clock is a quiet wood tap, separate from the brighter ceramic chip sounds.
  function effect(kind, offset = 0, speed = 1) {
    if (!available()) return;
    const now = context.currentTime;
    if (kind === 'flip') {
      // A single hand turn can expose two slots on the same animation frame.
      if (now-lastFlip < .035) return;
      lastFlip = now;
    }
    let buffer = effects.get(kind);
    if (!buffer) {
      const chip = kind === 'chip' || kind === 'receipt' || kind === 'return';
      const clock = kind === 'tick' || kind === 'lastTick';
      const notes = personalNotes[kind];
      const duration = {chip:.105,receipt:.18,return:.13,deal:.16,flip:.19,tick:.075,lastTick:.095,blocked:.15,
        win:.46,push:.27,loss:.24,collect:1.22,shuffle:.48}[kind];
      buffer = context.createBuffer(1,Math.ceil(context.sampleRate*duration),context.sampleRate);
      const samples = buffer.getChannelData(0);
      let low = 0, soft = 0, riffle = 0, nextLeaf = .018;
      const brush = (age, length) => age > 0 && age < length ? Math.sin(Math.PI*age/length)**2 : 0;
      for (let i=0;i<samples.length;i++) {
        const t = i/context.sampleRate;
        const noise = Math.random()*2-1;
        low += .36*(noise-low);
        soft += .065*(low-soft);
        if (kind === 'collect') {
          const sweep = .30*brush(t,.31)+.21*brush(t-.36,.28)+.18*brush(t-.73,.39);
          const contact = Math.max(0,t-1.174);
          const tap = Math.sin(2*Math.PI*395*contact)*Math.exp(-contact*125);
          samples[i] = sweep*(low-soft)+.12*tap;
        } else if (kind === 'shuffle') {
          if (t >= nextLeaf && t < .405) {
            riffle = .52+.43*Math.random();
            nextLeaf = t+.010+.011*Math.random()+.017*Math.abs(t-.21)/.21;
          }
          riffle *= 1-1/(.005*context.sampleRate);
          samples[i] = (.17*brush(t,.46)+.60*riffle*brush(t,.44))*(low-soft)+.11*brush(t-.39,.08)*soft;
        } else if (notes) {
          let ring = 0;
          for (const [start,pitch] of notes) {
            const age = t-start;
            if (age < 0) continue;
            const angle = 2*Math.PI*pitch*age;
            ring += (1-Math.exp(-age*260))*Math.exp(-age*24)*(Math.sin(angle)+.18*Math.sin(2*angle));
          }
          samples[i] = (kind === 'win' ? .18 : .12)*ring;
        } else if (clock || kind === 'blocked') {
          const pitch = clock ? (kind === 'lastTick' ? 980 : 820) : 330;
          const tone = Math.sin(2*Math.PI*pitch*t)+.25*Math.sin(2*Math.PI*1.59*pitch*t);
          samples[i] = (clock ? .1 : .13)*(1-Math.exp(-t*900))*Math.exp(-t*(clock ? 72 : 39))*tone;
        } else if (chip) {
          const returned = kind === 'return';
          const pitch = returned ? 1090 : 1680;
          const strike = age => (1-Math.exp(-age*1400))*Math.exp(-age*51)*
            (Math.sin(2*Math.PI*pitch*age)+.36*Math.sin(2*Math.PI*pitch*1.7*age)+.3*noise);
          let sound = strike(t);
          if (returned && t >= .033) sound += .65*strike(t-.033);
          if (kind === 'receipt' && t >= .079) sound += .8*strike(t-.079);
          samples[i] = (returned ? .115 : .17)*sound;
        } else {
          const envelope = Math.sin(Math.PI*t/duration)**2;
          const snap = kind === 'flip' ? .1*Math.exp(-(((t-.1)/.009)**2))*noise : 0;
          samples[i] = .35*envelope*(low-soft)+snap;
        }
        samples[i] *= Math.min(1,(samples.length-1-i)/(context.sampleRate*.005));
      }
      effects.set(kind,buffer);
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = speed;
    if (['chip','return','deal','flip'].includes(kind)) source.playbackRate.value = 1+(Math.random()-.5)*.04;
    const level = context.createGain();
    const underVoice = [...voices.values()].some(cue => cue.at < now+(buffer.duration-offset)/speed && cue.end > now);
    const handling = kind === 'collect' || kind === 'shuffle';
    level.gain.value = kind === 'lastTick' ? .32 : handling ? (underVoice ? .34 : .66) : underVoice ? .52 : .82;
    source.connect(level);
    level.connect(volume);
    track(source,noises,null,level);
    source.start(0,offset);
    if (personalNotes[kind]) afterPersonalResult = now+buffer.duration+.07;
  }
  function bettingClock(seconds) {
    if (seconds === 1) void announce('closed','closed');
    if (lastBetSecond !== undefined && seconds >= lastBetSecond) return;
    const previous = lastBetSecond;
    lastBetSecond = seconds;
    // Never catch up missed beats after joining, reconnecting or waking a phone.
    if (seconds >= 1 && seconds <= 5 && previous === seconds+1) effect(seconds === 1 ? 'lastTick' : 'tick');
  }
  function beginRound(key, keepResult) {
    if (audioRound === key) return;
    // A combined result can end just inside the next betting window. Let the last
    // words finish, then call the new round. Reconnects always start with clean audio.
    if (!keepResult || ![...voices.values()].some(cue => cue.key === 'result')) silence();
    else { lastBetSecond = undefined; stopSources(noises); }
    spoken.clear();
    audioRound = key;
  }
  return {announce,beginRound,bettingClock,cancelWaitingPeel,currentCue,effect,silence,unlock,listenForGesture};
}

function draftsByMarket() {
  return drafts.reduce((bets, {key,value}) => ({...bets, [key]:(bets[key] || 0) + value}), {});
}

const sum = map => Object.values(map).reduce((value, next) => value + next, 0);
const phaseKey = value => value.round + ':' + value.phase;
const isBetting = () => connected && !document.hidden && state?.phase === 'betting' &&
  performance.now()-syncedAt < deskTimeout && performance.now() < ends;
const squeezeExpired = () => state?.canSqueeze && !state.done && finishedKey !== phaseKey(state) && performance.now() >= ends;
const phaseElapsed = () => state ? state.elapsed + (connected ? performance.now() - syncedAt : 0) : 0;
function drawingMarker() {
  if (state?.markerAt == null) return false;
  const sinceMarker = phaseElapsed() - state.markerAt;
  return sinceMarker >= 0 && sinceMarker < state.markerPause;
}
function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function noteScope(snapshot) {
  return deskId+'.'+snapshot.session+'.'+(snapshot.walletScope || '');
}

function peelNoteFrom(storage, snapshot) {
  const key = 'baccarat.peel.'+noteScope(snapshot)+'.'+snapshot.round+'.'+snapshot.phase;
  const note = JSON.parse(storage.getItem(key));
  if (note?.session === snapshot.session && note.round === snapshot.round && note.value?.phase === snapshot.phase) {
    return note;
  }
}

function readRoundNote(name, snapshot) {
  if (!snapshot.walletScope) return;
  if (name === 'peel') {
    let shared, fallback;
    try { shared = peelNoteFrom(localStorage,snapshot); } catch { /* Storage can be unavailable. */ }
    try { fallback = peelNoteFrom(sessionStorage,snapshot); } catch { /* Keep shared progress. */ }
    if (!fallback) return shared?.value;
    if (!shared) return fallback.value;
    const latest = (fallback.savedAt ?? 0) > (shared.savedAt ?? 0) ? fallback : shared;
    return {...latest.value,shown:[...new Set([...(shared.value.shown ?? []),...(fallback.value.shown ?? [])])]};
  }
  try {
    const key = 'baccarat.'+name+'.'+noteScope(snapshot);
    const note = JSON.parse(sessionStorage.getItem(key));
    if (note?.session === snapshot.session && note.round === snapshot.round) return note.value;
  } catch { /* The table also works without browser storage. */ }
}

function savePeelNote(storage, snapshot, value) {
  const prefix = 'baccarat.peel.'+noteScope(snapshot)+'.';
  const key = prefix+snapshot.round+'.'+snapshot.phase;
  if (!storage.getItem(key)) {
    // A resumed old tab may clean up its past, never a later round or another account.
    for (let i=storage.length-1; i>=0; i--) {
      const stored = storage.key(i);
      if (stored?.startsWith(prefix) && Number(stored.slice(prefix.length).split('.')[0]) < snapshot.round) {
        storage.removeItem(stored);
      }
    }
  }
  storage.setItem(key,JSON.stringify({session:snapshot.session,round:snapshot.round,savedAt:Date.now(),value}));
}

function writeRoundNote(name, value) {
  if (!state?.walletScope) return;
  if (name === 'peel') {
    if (value.phase !== state.phase) return;
    const previous = readRoundNote(name,state);
    if (previous?.shown) value.shown = [...new Set([...previous.shown,...value.shown])];
    try { savePeelNote(localStorage,state,value); return; } catch { /* Try this tab. */ }
    try { savePeelNote(sessionStorage,state,value); } catch { /* In-memory play continues. */ }
    return;
  }
  try {
    const key = 'baccarat.'+name+'.'+noteScope(state);
    if (value == null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key,JSON.stringify({session:state.session,round:state.round,value}));
  } catch { /* The current tab still has its in-memory state. */ }
}

function saveDrafts() {
  writeRoundNote('draft',drafts.length ? {bets:drafts,selected} : null);
}

function savePeel() {
  if (state && deck && frameKey === phaseKey(state)) {
    writeRoundNote('peel',{phase:state.phase,shown:[...locallyRevealed],cards:deck.progress?.()});
  }
}

function restoreDrafts(next) {
  const saved = readRoundNote('draft',next);
  if (Object.keys(next.confirmed).length || !Array.isArray(saved?.bets) || !saved.bets.length ||
      saved.bets.length > 1000 || !saved.bets.every(bet => bet && Object.hasOwn(markets,bet.key) && chips.includes(bet.value))) return;
  if (next.phase !== 'betting') { expiredDraft = true; return; }
  if (saved.bets.reduce((n,bet) => n+bet.value,0) > Math.min(tableMaximum,next.balance)) return;
  drafts = saved.bets;
  if (chips.includes(saved.selected)) selected = saved.selected;
}

function playMotion(node, id, frames, duration, delay = 0) {
  if (!canAnimate()) return;
  return node.animate(frames,{id,duration,delay,easing:'cubic-bezier(.21,.68,.26,1)',fill:'backwards'});
}

function chipFlight(bet, returning = false) {
  if (!canAnimate()) return;
  const face = $(`[data-chip="${bet.value}"] .chip-token`);
  const chip = face.getBoundingClientRect();
  const stake = $(`[data-bet="${bet.key}"] output`).getBoundingClientRect();
  if (!stake.width || !chip.width) return;
  const stage = flightLayer.getBoundingClientRect();
  const size = chip.width;
  const token = face.cloneNode(true);
  token.classList.add('flying-chip');
  token.setAttribute('aria-hidden','true');
  const x = chip.x + chip.width / 2, y = chip.y + chip.height / 2;
  Object.assign(token.style,{width:size+'px',height:size+'px',left:x-stage.x-size/2+'px',top:y-stage.y-size/2+'px'});
  flightLayer.append(token);
  const dx = stake.x + stake.width/2 - x, dy = stake.y + stake.height/2 - y;
  const path = [{transform:'translate(0,0) scale(1)'},{transform:`translate(${dx*.54}px,${dy*.54-6}px) scale(.8)`},
    {transform:`translate(${dx}px,${dy}px) scale(.5)`}];
  const motion = playMotion(token,returning ? 'chip-return' : 'chip-place',returning ? path.reverse() : path,220);
  motion.finished.catch(() => {}).finally(() => token.remove());
}

function removeDrafts(all) {
  if (!canEditWager() || !drafts.length) return;
  const removed = all ? drafts.splice(0) : [drafts.pop()];
  // One returning chip per affected position keeps a large clear legible.
  const positions = new Map(removed.map(bet => [bet.key,bet]));
  positions.forEach(bet => chipFlight(bet,true));
  audioDesk.effect('return');
  void syncChips();
  betMessage = '';
  marketState();
}

function isLuckySix(outcome) {
  return outcome.result === 'B' && outcome.B === 6;
}

function settledNet(confirmed) {
  if (Number.isFinite(state.net)) return state.net;
  // Older LAN tables send the final cards and confirmed stakes without a personal net.
  const {result,playerPair,bankerPair} = state.outcome;
  const six = isLuckySix(state.outcome);
  const factors = {P:result === 'P' ? 2 : Number(result === 'T'),
    B:six ? 1.5 : result === 'B' ? 2 : Number(result === 'T'), T:result === 'T' ? 9 : 0,
    PP:playerPair ? 12 : 0, BP:bankerPair ? 12 : 0, S6:six ? (state.open.B.length === 2 ? 13 : 21) : 0};
  return Object.entries(confirmed).reduce((net,[key,stake]) => net + stake * (factors[key] - 1),0);
}

function feedback(confirmed, placed, net) {
  if (exitRequested && (confirmedPending || uncertainBet || (placed && !state?.outcome))) {
    return placed ? '本局已下注，開獎後自動返回大廳' : '正在核對下注，請稍候';
  }
  if (!connected) return '';
  const entries = Object.entries(confirmed);
  if (state.phase === 'shoePrep') return '開靴完成後開始下注 · 30 秒';
  if (drawingMarker()) return '本局照常開牌及結算';
  const positions = entries.map(([key,value]) => markets[key] + ' ' + format(value)).join('、');
  if (state.phase === 'betting') {
    if (confirmedPending || uncertainBet) return '正在核對本局下注';
    if (savingChips) return '正在同步籌碼';
    if (state.draftError && !placed) return state.draftError + (isBetting() ? ' · 請先修改籌碼' : '');
    if (!isBetting()) return placed ? positions : drafts.length ? '正在核對封盤下注' : '本局已封盤 · 下局可下注';
    if (placed) return positions;
    if (betMessage) return betMessage;
    if (drafts.length) {
      const {key} = drafts.at(-1);
      return `封盤自動確認 · ${markets[key]} ${format(draftsByMarket()[key])}`;
    }
    return '點選籌碼後可撤銷；封盤自動確認';
  }
  if (state.draftError && !placed) return state.draftError;
  if (expiredDraft && !placed) return '封盤前未確認 · 本局觀牌';
  if (net !== null) {
    return '本局淨額 ' + (net > 0 ? '+' : '') + format(net) + ' 積分';
  }
  if (squeezeExpired()) return '咪牌時間已到 · 等待開牌';
  if (state.canSqueeze && !(state.done || finishedKey === phaseKey(state))) {
    if (!deck) return deckFailures ? '正在重新載入撲克牌' : '正在載入撲克牌';
    const [side,index] = groups[state.phase];
    return '輪到你咪' + names[side] + (index === 2 ? '家第三張' : '') + ' · 拖牌邊揭開';
  }
  if (!placed) return joinedAfterClose || state.phase === 'deal' ? '本局已封盤 · 下局可下注' : '本局觀牌';
  if (!confirmed.P && !confirmed.B) return '本局觀牌 · ' + positions;
  if (state.phase === 'deal') return '已確認 · 等待咪' + (confirmed.P ? '閒' : '莊');
  if (state.phase === 'player' && confirmed.B) return '閒家開牌後，輪到你咪莊';
  return '已投注 · ' + positions;
}

function canEditWager() {
  return isBetting() && !savingChips && !confirmedPending && !uncertainBet && !Object.keys(state.confirmed).length;
}

function animateIncomingChips(previous, current) {
  let flights = 0;
  for (const button of marketButtons) {
    const key = button.dataset.bet;
    const group = ['players','bots'].find(g => (current?.[g]?.[key] || 0) > (previous?.[g]?.[key] || 0));
    if (!group || button.querySelector('.incoming-coin') || flights >= 2) continue;
    const pile = button.querySelector('.pile-players');
    if (!pile || !pile.getBoundingClientRect().height) continue;
    const coin = document.createElement('i');
    coin.className = 'incoming-coin';
    coin.setAttribute('aria-hidden','true');
    pile.append(coin);
    const animation = coin.animate([{transform:'translate(-14px,-13px) scale(.85)',opacity:.25},
      {transform:'translate(-7px,-11px)',opacity:1,offset:.45},{transform:'translate(0,0)',opacity:1}],
      {duration:240,easing:'ease-out'});
    animation.onfinish = animation.oncancel = () => coin.remove();
    flights++;
  }
}

function marketState() {
  const confirmed = state?.confirmed || {};
  const placed = Object.keys(confirmed).length > 0;
  const bets = placed ? confirmed : draftsByMarket();
  const editable = canEditWager();
  marketButtons.forEach(button => {
    button.disabled = !editable;
    const key = button.dataset.bet;
    setText(button.querySelector('output'),bets[key] ? '我 '+format(bets[key]) : '');
    const humans = state?.publicBets?.players[key] || 0;
    const robots = state?.publicBets?.bots[key] || 0;
    const total = humans + robots;
    const shared = total ? '筹码 '+format(total) : '';
    let pile = button.querySelector('.pile-players');
    if (!pile && shared) {
      pile = document.createElement('span');
      pile.className = 'public-pile pile-players';
      button.querySelector('.bet-label').append(pile);
    }
    if (pile) {
      pile.hidden = !shared;
      if (pile.dataset.amount !== String(shared)) {
        pile.dataset.amount = String(shared);
        setText(pile,shared);
      }
    }
    button.toggleAttribute('data-placed',Boolean(bets[key]));
    const result = !settling && state?.outcome;
    button.toggleAttribute('data-win', Boolean(result && (result.result === key ||
      (key === 'BP' && result.bankerPair) || (key === 'PP' && result.playerPair) ||
      (key === 'S6' && isLuckySix(result)))));
  });
  document.querySelectorAll('[data-chip]').forEach(button => {
    button.disabled = !editable;
    button.setAttribute('aria-pressed', String(Number(button.dataset.chip) === selected));
  });
  $('#chip-prev').disabled = !editable || selected === chips[0];
  $('#chip-next').disabled = !editable || selected === chips.at(-1);
  const confirm = $('#confirm');
  $('#undo').disabled = $('#clear').disabled = !editable || !drafts.length;
  const waitingForDraft = savingChips && isBetting() && !confirmedPending && !uncertainBet && !placed;
  confirm.disabled = (!editable && !waitingForDraft) || !drafts.length || Boolean(queuedConfirm || state?.draftError);
  const status = placed ? '✓ 已確認' : queuedConfirm || confirmedPending || uncertainBet ? '確認中…' : '';
  if (status) confirm.dataset.status = placed ? 'confirmed' : 'pending';
  else delete confirm.dataset.status;
  setText(confirm,status || '確認下注');
  confirm.setAttribute('aria-label',status || '確認下注');
  const stakeLabel = $('#stake-label');
  const totalStake = sum(bets);
  setText(stakeLabel,placed ? '已下注' : drafts.length ? '待確認' : '本局下注');
  stakeLabel.parentElement.toggleAttribute('data-funded',totalStake > 0);
  setText($('#stake'),format(totalStake));
  if (state) setText($('#balance'),format(settling?.balance ?? state.balance));
  const net = !settling && state?.outcome && placed ? settledNet(confirmed) : null;
  const notice = $('#notice');
  if (net === null) delete notice.dataset.net;
  else notice.dataset.net = String(Math.sign(net));
  setText(notice,feedback(confirmed,placed,net));
}

function roadBoard(type, entries, columns, animate) {
  const board = $(`[data-road="${type}"]`);
  const previous = board.querySelector('[data-latest]');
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
        const six = type === 'beads' && isLuckySix(entry);
        const mark = document.createElement(six ? 'button' : 'span');
        mark.className = 'mark ' + entry.result + ' ' + type;
        if (type === 'beads') mark.textContent = six ? '6' : names[entry.result];
        if (six) {
          mark.type = 'button';
          mark.dataset.six = entry.bankerCards || '';
        }
        if (entry.ties && type === 'big') {
          mark.innerHTML = '<span class="tie">' + (entry.ties > 1 ? '<b>' + entry.ties + '</b>' : '') + '</span>';
        }
        if (entry.bankerPair) mark.insertAdjacentHTML('beforeend','<i class="bp"></i>');
        if (entry.playerPair) mark.insertAdjacentHTML('beforeend','<i class="pp"></i>');
        const label = names[entry.result] || (entry.result === 'R' ? '紅' : '藍');
        const tieInfo = entry.ties ? (entry.result === 'T' ? `和 ${entry.ties} 局` : `${label}、附帶 ${entry.ties} 局和`) : label;
        const sixLabel = six && ({2:'幸運六（兩張）',3:'幸運六（三張）'}[entry.bankerCards] || '幸運六');
        mark.title = [tieInfo,sixLabel,entry.bankerPair && '莊對',entry.playerPair && '閒對'].filter(Boolean).join('、');
        mark.setAttribute('aria-label',mark.title);
        if (!six) mark.setAttribute('role','img');
        cell.append(mark);
      }
      grid.append(cell);
    }
  }
  board.replaceChildren(grid);
  const next = grid.querySelector('[data-latest]');
  if (animate && next && (next.dataset.column !== previous?.dataset.column || next.dataset.row !== previous?.dataset.row ||
      next.firstChild.title !== previous?.firstChild.title)) {
    playMotion(next.firstChild,'road-entry',[{scale:.65,opacity:0},{scale:1.1,offset:.65},{scale:1,opacity:1}],240,160);
  }
}

$('.road-beads').addEventListener('click', event => {
  const bead = event.target.closest('.road-cell')?.querySelector('[data-six]');
  if (!bead) return;
  const cell = bead.parentElement;
  const note = $('#road-note');
  note.textContent = `第 ${Number(cell.dataset.column)*6+Number(cell.dataset.row)+1} 局 · ${bead.title}`;
  note.hidden = false;
  clearTimeout(roadNoteTimer);
  roadNoteTimer = setTimeout(() => { note.hidden = true; },3500);
});

function renderRoads(history, animate = false) {
  const shoe = [state?.session,state?.shoe].join(':');
  if (shoe !== sixShoe) {
    sixShoe = shoe;
    sixCards = {};
    try {
      const saved = JSON.parse(sessionStorage.getItem('baccarat.sixes'));
      if (saved?.shoe === shoe) sixCards = saved.cards || {};
    } catch { /* Historical winning sixes are always identifiable from the scores. */ }
  }
  const key = `${shoe}:${history.length}`;
  if (key === historyKey) return;
  historyKey = key;
  $('#road-note').hidden = true;
  const last = history.at(-1);
  if (last && isLuckySix(last) && !last.bankerCards && state?.phase === 'result' && [2,3].includes(state.open.B.length)) {
    sixCards[history.length-1] = state.open.B.length;
    try { sessionStorage.setItem('baccarat.sixes',JSON.stringify({shoe,cards:sixCards})); } catch { /* Use memory. */ }
  }
  roadBoard('big',layoutRoad(history),25,animate);
  roadBoard('beads',history.map((row,index) => ({...row,bankerCards:row.bankerCards ?? sixCards[index],
    row:index % 6,column:Math.floor(index / 6)})),9,animate);
  const streaks = makeStreaks(history);
  ['eye','small','roach'].forEach((type,index) => roadBoard(type,layoutRoad(deriveRoad(streaks,index + 1)),
    type === 'eye' ? 32 : 16,animate));
  const counts = {B:0,P:0,T:0,bankerPair:0,playerPair:0,S6:0,hands:history.length};
  for (const hand of history) {
    counts[hand.result]++;
    if (hand.bankerPair) counts.bankerPair++;
    if (hand.playerPair) counts.playerPair++;
    if (isLuckySix(hand)) counts.S6++;
  }
  for (const total of document.querySelectorAll('#tally [data-total]')) {
    setText(total,String(counts[total.dataset.total]));
  }
}

function handPoints(cards) {
  return cards.reduce((value, card) => {
    const rank = card.slice(0,-1);
    return value + (rank === 'A' ? 1 : Number(rank) || 0);
  },0) % 10;
}

function scoreRecording(cards, points) {
  const natural = cards.length === 2 && (points === 8 || points === 9);
  return (natural ? 'natural-' : 'pip-') + points;
}

function dealCard(side,index) {
  const slot = slotAt(side,index);
  const suffix = side.toLowerCase();
  audioDesk.effect('deal');
  if (index < 2) {
    void audioDesk.announce('deal-'+side+index,'deal-'+suffix);
  } else {
    void audioDesk.announce(state.phase,'third-'+suffix,...(state.canSqueeze ? ['peel-'+suffix] : []));
  }
  if (!slot || !canAnimate()) return;
  const stage = reference.getBoundingClientRect();
  const source = shoePoint.getBoundingClientRect();
  const rect = slot.getBoundingClientRect();
  const x = rect.left - stage.left;
  const y = rect.top - stage.top;
  const dx = source.x - rect.x - rect.width / 2;
  const dy = source.y - rect.y - rect.height / 2;
  const card = document.createElement('span');
  card.className = 'flying-card';
  const third = slot.classList.contains('third');
  card.classList.toggle('is-third',third);
  Object.assign(card.style,{left:`${x}px`,top:`${y}px`,width:`${rect.width}px`,height:`${rect.height}px`});
  slot.dataset.inFlight = '';
  flightLayer.append(card);
  const shoeAngle = third ? 65 : -26;
  const stacked = {transform:`translate(${dx}px,${dy}px) rotate(${shoeAngle}deg) scale(.58)`};
  const placed = {transform:'translate(0,0) rotate(0) scale(1)',opacity:1};
  const animation = card.animate([stacked,placed],{
    duration:dealFlightMs,fill:'both',easing:'cubic-bezier(.22,.62,.3,1)'
  });
  animation.finished.catch(() => {}).finally(() => {
    card.remove();
    delete slot.dataset.inFlight;
  });
}

const slotAt = (side, index) => $(`#cards-${side}`).children[index]?.firstElementChild;

function pose(node, angle, frameRect) {
  const rect = node.getBoundingClientRect();
  return {x:rect.x + rect.width/2 + (frameRect?.x || 0),y:rect.y + rect.height/2 + (frameRect?.y || 0),
    width:angle % 180 ? rect.height : rect.width,height:angle % 180 ? rect.width : rect.height,angle};
}

function collectHands(elapsed) {
  const hands = ['P','B'].map(side => [...document.querySelectorAll(`#cards-${side} .card.face`)].map(slot => ({
    slot, ...pose(slot,slot.classList.contains('third') ? 90 : 0)
  })));
  for (const hand of hands) {
    for (const {slot} of hand) slot.parentElement.style.visibility = 'hidden';
  }
  if (alreadyShownThrough < collectAt && elapsed-collectAt < 350 && hands.every(hand => hand.length >= 2)) {
    audioDesk.effect('collect',Math.max(0,elapsed-collectAt)/1000);
  }
  if (!canAnimate() || alreadyShownThrough >= collectAt || hands.some(hand => !hand[0]?.width)) return;

  const layer = flightLayer.getBoundingClientRect();
  const tray = discardPoint.getBoundingClientRect();
  const width = Math.min(...hands.map(hand => hand[0].width));
  const height = width * 1.5;
  const centers = hands.map(hand => ({x:(hand[0].x+hand[1].x)/2,y:(hand[0].y+hand[1].y)/2}));
  const mergeX = centers[0].x + (centers[1].x-centers[0].x)*.33;
  const mergeY = Math.max(centers[0].y,centers[1].y) + height*.12;
  const stack = document.createElement('div');
  stack.className = 'discard-stack';
  Object.assign(stack.style,{left:mergeX-layer.x+'px',top:mergeY-layer.y+'px'});
  flightLayer.append(stack);

  // Local card motion squares each hand. Its parent moves the squared packet;
  // the outer stack alone carries both packets into the tray.
  function move(node,id,frames,delay,duration) {
    const animation = node.animate(frames,{id,delay,duration,fill:'both',easing:'linear'});
    animation.currentTime = Math.max(0,elapsed-collectAt);
    return animation;
  }
  const glide = 'cubic-bezier(.32,.05,.24,1)';
  hands.forEach((hand,side) => {
    const center = centers[side];
    const packet = document.createElement('div');
    packet.className = 'discard-packet';
    stack.append(packet);
    hand.forEach(({slot,x,y,width:w,height:h,angle},i) => {
      const card = document.createElement('span');
      card.className = 'flying-card discard-card';
      const face = slot.querySelector('img,.fallback');
      if (face) card.append(face.cloneNode(true));
      Object.assign(card.style,{width:width+'px',height:height+'px',left:-width/2+'px',top:-height/2+'px'});
      packet.append(card);
      move(card,'discard-gather',[
        {transform:`translate(${x-center.x}px,${y-center.y}px) rotate(${angle}deg) scale(${w/width},${h/height})`,easing:glide},
        {transform:`translate(${i*1.3}px,${-i*1.2}px) rotate(${(i-1)*1.4}deg) scale(1)`}
      ],side*30+i*17,285);
    });
    move(packet,'discard-merge',[
      {transform:`translate(${center.x-mergeX}px,${center.y-mergeY}px) rotate(0deg)`,easing:glide},
      {transform:`translate(${side*1.8}px,${-side*2}px) rotate(${side*1.5}deg)`}
    ],365+side*34,280);
  });
  const dx = tray.x-mergeX, dy = tray.y-mergeY;
  const trayWidth = $('.dealer').getBoundingClientRect().width * 45/665;
  const scale = trayWidth/width;
  const drop = move(stack,'discard-to-tray',[
    {transform:'translate(0,0) rotateX(0deg) scale(1)',easing:glide},
    {offset:.74,transform:`translate(${dx}px,${dy-trayWidth*.57}px) rotateX(115deg) scale(${scale})`,easing:'ease-in'},
    {offset:.94,transform:`translate(${dx}px,${dy}px) rotateX(115deg) scale(${scale})`},
    {transform:`translate(${dx}px,${dy+1}px) rotateX(115deg) scale(${scale})`}
  ],725,490);
  stack.style.setProperty('--stack-w',width+'px');
  stack.style.setProperty('--stack-h',height+'px');
  drop.finished.then(() => stack.remove(),() => stack.remove());
}

function visiblePose(slot,angle) {
  const moving = arrivalFlights.get(slot)?.effect.target;
  if (!moving) return pose(slot,angle);
  const rect = moving.getBoundingClientRect();
  const matrix = new DOMMatrix(getComputedStyle(moving).transform);
  return {x:rect.x+rect.width/2,y:rect.y+rect.height/2,width:moving.offsetWidth*Math.hypot(matrix.a,matrix.b),
    height:moving.offsetHeight*Math.hypot(matrix.c,matrix.d),angle:Math.atan2(matrix.b,matrix.a)*180/Math.PI};
}

function transferCard(from, to, destination, face, id) {
  if (!canAnimate() || !from.width || !to.width) return;
  const stage = flightLayer.getBoundingClientRect();
  const {width,height} = to;
  const turn = ((from.angle - to.angle + 540) % 360) - 180;
  const card = document.createElement('span');
  card.className = 'flying-card';
  if (face) card.append(face.cloneNode(true));
  Object.assign(card.style,{left:to.x-stage.x-width/2+'px',top:to.y-stage.y-height/2+'px',width:width+'px',height:height+'px'});
  flightLayer.append(card);
  const motion = playMotion(card,id,[
    {transform:`translate(${from.x-to.x}px,${from.y-to.y}px) rotate(${to.angle+turn}deg) scale(${from.width/width},${from.height/height})`},
    {transform:`translate(0,0) rotate(${to.angle}deg) scale(1)`}
  ],240);
  arrivalFlights.get(destination)?.cancel();
  arrivalFlights.set(destination,motion);
  destination.style.opacity = '0';
  motion.finished.catch(() => {}).finally(() => {
    card.remove();
    if (arrivalFlights.get(destination) !== motion) return;
    destination.style.removeProperty('opacity');
    arrivalFlights.delete(destination);
  });
}

function clearFlights() {
  delivery = undefined;
  for (const motion of flightLayer.getAnimations({subtree:true})) motion.cancel();
}

function turnOver(card,index) {
  const back = document.createElement('span');
  back.className = 'turn-back';
  card.append(back);
  const axis = index === 2 ? 'X' : 'Y';
  const delay = index === 1 ? 55 : 0;
  const motion = playMotion(card,'card-flip',[
    {transform:`perspective(550px) rotate${axis}(-180deg)`},{transform:`perspective(550px) rotate${axis}(0deg)`}
  ],300,delay);
  playMotion(back,'flip-back',[{opacity:1},{opacity:1,offset:.49},{opacity:0,offset:.5},{opacity:0}],300,delay);
  playMotion(card.nextElementSibling,'card-caption',[{opacity:0},{opacity:1}],110,delay+135);
  return motion.finished.catch(() => {}).finally(() => back.remove());
}

function displayPoints(side, value, flips) {
  const points = $(`#points-${side}`);
  if (!flips.length) {
    const pending = pointTurns.get(side);
    if (pending && pending.round === state?.round && pending.value === value) return;
    pointTurns.delete(side);
    setText(points,value);
    return;
  }
  const turn = {round:state.round,value};
  pointTurns.set(side,turn);
  return Promise.all(flips).then(() => {
    if (pointTurns.get(side) !== turn) return;
    pointTurns.delete(side);
    setText(points,value);
    playMotion(points,'hand-score',[{opacity:.6},{opacity:1}],130);
  });
}

// Keep physical slots mounted while other cards arrive or a state poll updates the table.
for (const side of ['P','B']) {
  for (let i = 0; i < 3; i++) {
    const unit = document.createElement('span');
    unit.className = 'card-unit';
    const card = document.createElement('span');
    card.className = i === 2 ? 'card third' : 'card';
    const caption = document.createElement('span');
    caption.className = 'card-value';
    caption.setAttribute('aria-hidden','true');
    unit.append(card,caption);
    $(`#cards-${side}`).append(unit);
  }
}

function showFlights(elapsed, dealShown) {
  if (!state) return;
  if (state.round !== flightRound) {
    flightRound = state.round;
    flown.clear();
    clearFlights();
    flightLayer.replaceChildren();
    for (const unit of document.querySelectorAll('.card-unit')) unit.style.removeProperty('visibility');
  }
  if (!connected || document.hidden) return;
  if (state.phase === 'deal') {
    for (const [side,index,time] of dealShown) {
      const key = side + index;
      if (flown.has(key)) continue;
      flown.add(key);
      if (time > alreadyShownThrough && elapsed - time < 500) dealCard(side,index);
    }
  }
  if (groups[state.phase]?.[1] === 2 && elapsed >= thirdDelay() && !flown.has(state.phase)) {
    flown.add(state.phase);
    if (thirdDelay() > alreadyShownThrough && elapsed - thirdDelay() < 650) dealCard(groups[state.phase][0],2);
  }
  if (state.phase === 'result' && elapsed >= collectAt && !flown.has('discard')) {
    flown.add('discard');
    collectHands(elapsed);
  }
}

function thirdDelay() {
  return state?.markerAt === 0 ? state.markerPause : 0;
}

function renderHands(animateFaces = false) {
  const opened = {P:[...(state?.open.P || [])], B:[...(state?.open.B || [])]};
  const active = groups[state?.phase];
  const localDone = state && (finishedKey === phaseKey(state) || state.done);
  if (active && state.canSqueeze) {
    const [side,start] = active;
    // The cards in this seat's hand stay face-down until its individual reveals.
    opened[side] = opened[side].slice(0,start);
    if (localDone) opened[side].push(...state.squeeze);
    else if (frameKey === phaseKey(state)) {
      for (const index of locallyRevealed) opened[side][start + index] = state.squeeze[index];
    }
  }
  const elapsed = phaseElapsed();
  const lifted = Boolean(deck && active && state.canSqueeze && !localDone && (active[1] === 0 || elapsed >= thirdDelay() + 540));
  if (lifted && reference.dataset.layout !== 'squeeze' && canAnimate() &&
      state.squeeze.every((_,i) => slotAt(active[0],active[1]+i).classList.contains('back'))) {
    delivery = {key:phaseKey(state),from:state.squeeze.map((_,i) => pose(slotAt(active[0],active[1]+i),active[1] === 2 ? 90 : 0))};
  }
  const layout = !state ? 'connecting' : state.phase === 'shoePrep' ? 'shoe' : state.phase === 'betting' ? 'betting' : lifted ? 'squeeze' : 'hands';
  const elapsedDeal = initialDeal.map(([side,index,time]) =>
    [side,index,time + (state?.markerAt != null && time >= state.markerAt ? state.markerPause : 0)]).filter(([, , time]) => time <= elapsed);
  const revealed = layout === 'hands' || layout === 'squeeze' ? (state.phase === 'deal' ? elapsedDeal : initialDeal) : [];
  const thirdArrived = elapsed >= thirdDelay();
  const key = JSON.stringify([opened, active?.[0],active?.[1],layout,revealed,thirdArrived,!!deck]);
  if (handKey === key) { showFlights(elapsed,revealed); return; }
  handKey = key;
  const reposition = [];
  const addingThird = active?.[1] === 2 && !slotAt(active[0],2).matches('.face,.back');
  if (canAnimate() && layout !== 'betting' && (reference.dataset.layout !== layout || addingThird)) {
    for (const slot of document.querySelectorAll('.card.face')) {
      if (parkingFromHand.has(slot)) continue;
      const angle = slot.classList.contains('third') ? 90 : 0;
      reposition.push({slot,angle,value:slot.dataset.value,from:visiblePose(slot,angle)});
    }
  }
  reference.dataset.layout = layout;
  const completed = [];
  for (const side of ['P','B']) {
    const count = revealed.filter(([card]) => card === side).length;
    const flips = [];
    for (let index = 0; index < 3; index++) {
      const card = slotAt(side,index);
      const wasBack = card.classList.contains('back');
      const value = opened[side][index];
      const face = value && deck;
      const inHand = lifted && side === active[0] && index >= active[1] && index < active[1] + state.squeeze.length;
      const back = !value && !inHand && (index < count || (thirdArrived && active?.[0] === side && index === active?.[1] && index === 2));
      card.className = 'card' + (index === 2 ? ' third' : '') + (value ? ' face' : back ? ' back' : '');
      if (value === card.dataset.value && (!value || !!face === !!card.querySelector('img'))) continue;
      card.replaceChildren();
      if (value) card.dataset.value = value;
      else delete card.dataset.value;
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
      const caption = card.nextElementSibling;
      caption.className = 'card-value' + (value && /[♥♦]$/.test(value) ? ' red-suit' : '');
      caption.textContent = value || '';
      if (animateFaces && wasBack && value) {
        audioDesk.effect('flip');
        if (canAnimate()) flips.push(turnOver(card,index));
      }
    }
    const visible = opened[side].filter(Boolean);
    const shown = displayPoints(side,visible.length >= 2 ? String(handPoints(visible)) : '–',flips);
    if (shown) completed.push(shown);
  }
  for (const {slot,angle,value,from} of reposition) {
    if (value !== slot.dataset.value) continue;
    const to = pose(slot,angle);
    if (Math.hypot(to.x-from.x,to.y-from.y) > 2 || Math.abs(to.width-from.width) > 2) {
      transferCard(from,to,slot,slot.querySelector('img'),'hand-reflow');
    }
  }
  showFlights(elapsed,revealed);
  return completed;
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
  if (!connected || sendingDone || !state || finishedKey !== phaseKey(state) || state.done) return;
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
  zone.hidden = !deck || !state?.canSqueeze || !group || complete || (group[1] === 2 && phaseElapsed() < thirdDelay() + 540);
  const locked = !connected || document.hidden || performance.now() >= ends || zone.hidden;
  if (zone.inert !== locked) {
    zone.inert = locked;
    if (locked && frameKey === key) deck?.suspend?.();
  }
  if (locked) return;
  $('#squeeze-title').textContent = group[2];
  if (frameKey === key) return;
  const api = deck;
  locallyRevealed.clear();
  const saved = readRoundNote('peel',state);
  if (saved?.phase === state.phase && Array.isArray(saved.shown)) {
    for (const index of saved.shown) if (Number.isInteger(index) && index >= 0 && index < state.squeeze.length) locallyRevealed.add(index);
  }
  function finishHand() {
    if (!state || phaseKey(state) !== key || locallyRevealed.size !== (group[1] === 2 ? 1 : 2)) return;
    audioDesk.cancelWaitingPeel();
    finishedKey = key;
    renderHands();
    renderPhase();
    syncSqueeze();
    marketState();
    void reportDone();
  }
  if (locallyRevealed.size === state.squeeze.length) return finishHand();
  const frameRect = () => frame.getBoundingClientRect();
  const onReveal = (index,button,angle) => {
    if (state && phaseKey(state) === key) {
      audioDesk.effect('flip');
      const from = pose(button,angle,frameRect());
      const value = state.squeeze[index];
      const round = state.round;
      const slot = slotAt(group[0],group[1]+index);
      parkingFromHand.add(slot);
      locallyRevealed.add(index);
      savePeel();
      renderHands();
      // The last reveal also changes the layout. Measure its final resting place after that change.
      requestAnimationFrame(() => {
        parkingFromHand.delete(slot);
        if (state.round !== round || slot.dataset.value !== value) return;
        transferCard(from,pose(slot,group[1] === 2 ? 90 : 0),slot,slot.querySelector('img'),'card-park');
      });
    }
  };
  try {
    api.start(state.squeeze,finishHand,onReveal,[...locallyRevealed],
      saved?.phase === state.phase && Array.isArray(saved.cards) ? saved.cards : [],savePeel);
    frameKey = key;
    audioDesk.currentCue();
  } catch {
    retryDeck();
    zone.hidden = zone.inert = true;
    renderHands();
    renderPhase();
    marketState();
    return;
  }
  if (locallyRevealed.size) renderHands();
  if (delivery?.key === key) {
    const rect = frameRect();
    delivery.from.forEach((from,i) => {
      const button = frame.contentDocument.querySelector(`[data-squeeze="${i}"]`);
      if (button) transferCard(from,pose(button,group[1] === 2 ? 90 : 0,rect),button.querySelector('.peel-surface'),null,'card-to-hand');
    });
    delivery = undefined;
  }
}

function renderClock() {
  const seconds = Math.max(0,Math.ceil((ends - performance.now()) / 1000));
  const timed = isBetting() || (connected && state.canSqueeze && !state.done && seconds > 0 && finishedKey !== phaseKey(state) && !drawingMarker());
  const digits = $('#clock');
  digits.hidden = !timed;
  const clock = $('.center-clock');
  const urgent = String(timed && seconds <= 5);
  if (clock.dataset.urgent !== urgent) clock.dataset.urgent = urgent;
  if (timed) {
    setText(digits,String(seconds).padStart(2,'0'));
    if (state.phase === 'betting') {
      if (seconds === 1) setText($('#clock-caption'),'即將封盤');
      audioDesk.bettingClock(seconds);
      const duration = Math.max(1,Math.round((state.serverElapsed + state.remaining) / 1000));
      digits.style.setProperty('--time-left',Math.min(1,seconds / duration) + 'turn');
    }
  }
}

const shoeScene = $('.shoe-scene');
const shoeCaption = $('.shoe-caption');
let shoeSceneKey = '';
let shoeMotions = [];

function buildShoeScene(t, elapsed) {
  const layer = shoeScene.getBoundingClientRect();
  const centerOf = node => {
    const box = node.getBoundingClientRect();
    return [box.x + box.width / 2 - layer.x, box.y + box.height / 2 - layer.y];
  };
  const [cx,cy] = centerOf($('#shuffle-center'));
  const [sx,sy] = centerOf(shoePoint);
  const [tx,ty] = centerOf(discardPoint);
  const play = $('.play').getBoundingClientRect();
  const w = Math.min(play.width * .15,play.height * .13);
  const h = w * 1.48;
  shoeScene.style.setProperty('--pack-w',w+'px');
  shoeScene.style.setProperty('--pack-h',h+'px');
  const duration = t.burnAt + t.burnStep * t.burnCount;
  const gather = state.shoe > 1 ? t.cutAt * .28 : 0;
  const shuffleTime = t.cutAt - gather;
  function poseAt(ms,x,y,angle,scale,opacity=1) {
    return {offset:ms/duration,opacity,transform:`translate(${x-w/2}px,${y-h/2}px) rotate(${angle}deg) scale(${scale})`};
  }
  function animate(node,id,frames) {
    const motion = node.animate(frames,{id,duration,fill:'both'});
    motion.currentTime = Math.min(elapsed,duration);
    if (reduceMotion.matches) motion.pause();
    shoeMotions.push(motion);
  }
  const packs = shoeScene.querySelectorAll('.shoe-pack');
  for (const [index,sign] of [-1,1].entries()) {
    const stack = (ms,x,y,angle,scale=1,opacity=1) => poseAt(ms,cx+x*w,cy+y*h,angle,scale,opacity);
    const frames = gather ? [poseAt(0,index ? tx : sx,index ? ty : sy,index ? 3 : -23,.5),
      stack(gather,sign*.12,0,sign*3)] : [stack(0,sign*.12,0,sign*3)];
    for (const start of [gather, gather + shuffleTime * .47]) {
      frames.push(stack(start+shuffleTime*.12,sign*.86,-.10,sign*15),
        stack(start+shuffleTime*.28,sign*.43,-.03,sign*9),
        stack(start+shuffleTime*.43,sign*.05,index*.035,sign*2));
    }
    frames.push(stack(t.cutAt,0,index*.035,0),stack(t.cutAt+420,sign*.81,index ? -.19 : .13,sign*4),
      stack(t.cutAt+850,sign*.52,index ? .12 : -.15,sign*2),
      stack(t.insertAt-160,0,index ? .05 : -.06,0),stack(t.loadAt,0,index*.03,0),
      poseAt(t.burnAt-380,sx,sy,-23,.5),poseAt(t.burnAt-220,sx,sy,-23,.42,0));
    animate(packs[index],'shoe-packet',frames);
  }
  // Alternate small groups from the two packets as their inside corners meet.
  for (let i=0; i<6; i++) {
    const leaf = document.createElement('i');
    leaf.className = 'shuffle-leaf';
    shoeScene.append(leaf);
    const sign = i%2 ? 1 : -1;
    const frames = [poseAt(0,cx,cy,0,1,0)];
    for (const pass of [gather,gather+shuffleTime*.47]) {
      const start = pass + shuffleTime*(.15+.019*i);
      frames.push(poseAt(start,cx+sign*.73*w,cy-.10*h,sign*14,1,0),
        poseAt(start+55,cx+sign*.61*w,cy-.15*h,sign*12,1),
        poseAt(start+shuffleTime*.12,cx+sign*.15*w,cy+.01*h,sign*3,1),
        poseAt(start+shuffleTime*.15,cx+sign*.07*w,cy+.01*h,sign,1,0));
    }
    animate(leaf,'riffle',frames);
  }
  animate(shoeScene.querySelector('.shoe-marker'),'insert-marker',[
    poseAt(0,cx+1.65*w,cy,-10,.94,0),poseAt(t.insertAt,cx+1.65*w,cy,-10,.94,0),
    poseAt(t.insertAt+180,cx+1.4*w,cy,-8,.94),poseAt(t.loadAt-320,cx+.15*w,cy,0,.94),
    poseAt(t.loadAt-130,cx+.04*w,cy,0,.94,0)]);
  const meter = shoeCaption.querySelector('.burn-count');
  meter.replaceChildren();
  for (let i=0; i<t.burnCount; i++) {
    const card = document.createElement('i');
    card.className = 'burn-card';
    shoeScene.append(card);
    meter.append(document.createElement('span'));
    const begin = t.burnAt + i*t.burnStep;
    const dx = (i%3-1)*1.2, dy = -i*.7;
    animate(card,'shoe-burn',[
      poseAt(0,sx,sy,-23,.48,0),poseAt(begin,sx,sy,-23,.48,0),
      poseAt(begin+t.burnStep*.12,sx,sy,-20,.57),
      poseAt(begin+t.burnStep*.48,(sx+tx)/2,(sy+ty)/2+h*.45,-5,.78),
      poseAt(begin+t.burnStep,tx+dx,ty+dy,3,.49)]);
  }
}

function renderShoe() {
  const t = state?.shoeSetup;
  const elapsed = phaseElapsed();
  const key = t && [state.session,state.shoe,innerWidth,innerHeight,reduceMotion.matches].join(':');
  if (key !== shoeSceneKey) {
    shoeSceneKey = key;
    shoeMotions.forEach(motion => motion.cancel());
    shoeMotions = [];
    shoeScene.querySelectorAll('.burn-card,.shuffle-leaf').forEach(card => card.remove());
    shoeScene.hidden = shoeCaption.hidden = !t;
    if (t) buildShoeScene(t,elapsed);
  }
  if (t) {
    const gather = state.shoe > 1 ? t.cutAt*.28 : 0;
    const shuffleTime = t.cutAt-gather;
    for (const pass of [0,1]) {
      const at = gather+shuffleTime*(.15+.47*pass);
      const key = 'riffle-'+pass;
      if (elapsed < at || flown.has(key)) continue;
      flown.add(key);
      if (at > alreadyShownThrough && elapsed-at < 250) {
        const speed = 480/(shuffleTime*.25);
        audioDesk.effect('shuffle',(elapsed-at)*speed/1000,speed);
      }
    }
    const burn = Math.max(0,Math.min(t.burnCount,Math.floor((elapsed-t.burnAt)/t.burnStep)));
    const collecting = state.shoe > 1 && elapsed < t.cutAt*.28;
    const label = collecting ? '收回餘牌' : elapsed < t.cutAt ? '洗牌' : elapsed < t.insertAt ? '切牌' : elapsed < t.loadAt ? '插入黃卡' :
      elapsed < t.burnAt ? '裝入牌靴' : '開靴燒牌';
    const action = collecting ? '收回靴尾餘牌與棄牌' : elapsed < t.cutAt ? '八副牌洗勻' : elapsed < t.insertAt ? '分疊，交錯合回' :
      elapsed < t.loadAt ? '靠近牌尾插入' : elapsed < t.burnAt ? '牌面向下入靴' : `已燒 ${burn} ／ ${t.burnCount} 張`;
    const meter = shoeCaption.querySelector('.burn-count');
    meter.hidden = elapsed < t.burnAt;
    shoeCaption.toggleAttribute('data-burning',!meter.hidden);
    [...meter.children].forEach((el,i) => el.toggleAttribute('data-burned',i < burn));
    setText($('#shoe-action'),action);
    // A reduced-motion table shows the resting positions and count for each step.
    if (!connected && !reduceMotion.matches) {
      for (const motion of shoeMotions) {
        if (motion.playState !== 'paused') {
          motion.pause();
          motion.currentTime = Math.min(elapsed,t.burnAt+t.burnCount*t.burnStep);
        }
      }
    } else if (reduceMotion.matches) {
      const step = elapsed < t.cutAt ? (collecting ? 0 : t.cutAt*.43) : elapsed < t.insertAt ? t.cutAt+420 : elapsed < t.loadAt ? t.insertAt+180 :
        elapsed < t.burnAt ? t.burnAt-380 : t.burnAt+burn*t.burnStep;
      shoeMotions.forEach(motion => { motion.currentTime = step; });
    } else if (shoeMotions.length) {
      const time = Math.min(elapsed,t.burnAt+t.burnCount*t.burnStep);
      if (shoeMotions[0].playState === 'paused') shoeMotions.forEach(motion => { motion.currentTime = time; motion.play(); });
      if (Math.abs(shoeMotions[0].currentTime-time) > 180) shoeMotions.forEach(motion => { motion.currentTime = time; });
    }
    return label;
  }
}

function drawCutCard(icon,elapsed) {
  const lip = $('#cut-card-lip').getBoundingClientRect();
  const layer = flightLayer.getBoundingClientRect();
  const dest = pose(icon,0);
  const width = Math.max(25,Math.min(54,$('.dealer').clientWidth*.078));
  const height = width*1.5;
  const card = document.createElement('i');
  card.className = 'cut-card-flight';
  Object.assign(card.style,{width:width+'px',height:height+'px',left:lip.x-layer.x-width/2+'px',top:lip.y-layer.y-height/2+'px'});
  flightLayer.append(card);
  const angle = 18 * Math.PI/180;
  // Move along the shoe's axis while exposing the bottom edge. The cut line stays at the lip.
  function emerge(offset,exposed,easing) {
    const depth = (exposed-.5)*height*.8;
    return {offset,easing,clipPath:`inset(${(1-exposed)*100}% 0 0 0)`,
      transform:`translate(${-Math.sin(angle)*depth}px,${Math.cos(angle)*depth}px) rotate(18deg) scale(1,.8)`};
  }
  const motion = card.animate([
    emerge(0,0,'ease-out'),emerge(.23,.55,'linear'),emerge(.57,.55,'ease-in'),emerge(.71,1,'cubic-bezier(.25,.35,.25,1)'),
    {offset:1,clipPath:'inset(0% 0 0 0)',transform:`translate(${dest.x-lip.x}px,${dest.y-lip.y}px) rotate(-12deg) scale(${icon.offsetWidth/width},${icon.offsetHeight/height})`}
  ],{id:'draw-marker',duration:state.markerPause,fill:'both',easing:'linear'});
  motion.currentTime = elapsed;
  motion.finished.then(() => card.remove(),() => card.remove());
}

function renderTail() {
  const flag = $('#tail-flag');
  const visible = state.markerAt != null ? phaseElapsed() >= state.markerAt : state.tail;
  const entering = flag.hidden && visible;
  flag.hidden = !visible;
  const elapsed = phaseElapsed()-state.markerAt;
  if (entering && connected && state.markerAt != null && state.markerAt > alreadyShownThrough && elapsed >= 0 && elapsed < state.markerPause) {
    void audioDesk.announce('tail','tail');
    if (canAnimate()) drawCutCard(flag.querySelector('i'),elapsed);
  }
}

function renderPhase() {
  reference.toggleAttribute('data-dealer-live', connected && !document.hidden);
  const betting = isBetting();
  if (connected && state.phase === 'betting' && !betting) void audioDesk.announce('closed','closed');
  const outcome = !settling && state.outcome;
  const waiting = state.canSqueeze && (state.done || finishedKey === phaseKey(state));
  const shoeLabel = renderShoe();
  renderTail();
  const marker = drawingMarker();
  const label = !connected ? '桌台重連中' : marker ? '抽出黃卡' : shoeLabel || (state.phase === 'betting' ? (betting ? (ends-performance.now()<=1000 ? '即將封盤' : '開始下注') : '停止下注') : state.phase === 'deal' ?
    (phaseElapsed() < initialDeal[0][2] ? '停止下注' : '開始發牌') :
    settling ? '開牌中' : outcome ? (outcome.result === 'T' ? '開和' : names[outcome.result] + '家勝') :
    state.canSqueeze ? (waiting ? '等待同桌' : squeezeExpired() ? '等待開牌' : !deck ? (deckFailures ? '牌面重試中' : '載入牌面') : groups[state.phase][2]) :
      state.tableSqueezing && groups[state.phase] ? '同桌咪'+names[groups[state.phase][0]]+'牌' :
      ({player:'閒家開牌',banker:'莊家開牌',playerThird:'閒家補牌',bankerThird:'莊家補牌'})[state.phase]);
  const caption = $('#clock-caption');
  if (caption.textContent !== label) {
    caption.textContent = label;
    playMotion($('.center-clock'),'phase-change',[{scale:.96,opacity:.7},{scale:1,opacity:1}],220);
  }
  $('.center-clock').dataset.mode = betting ? 'betting' : marker ? 'marker' : label === '停止下注' ? 'sealed' : state.phase;
  renderClock();
  const drawSummary = outcome && (Math.max(handPoints(state.open.P.slice(0,2)),handPoints(state.open.B.slice(0,2))) >= 8
    ? '8／9 點例牌 · 不補牌' : ['P','B'].map(side => names[side] + (state.open[side].length === 3 ? '補一張' : '停牌')).join(' · '));
  const detail = $('#round-detail');
  const detailText = !connected || marker ? '' : drawSummary ||
    (state.phase === 'deal' && phaseElapsed() >= initialDeal[0][2] ? '閒 → 莊 → 閒 → 莊' : waiting ? '你已咪完' : '');
  detail.hidden = reference.dataset.layout !== 'hands' || !detailText;
  setText(detail, detailText);
  const previous = state.history.at(state.phase === 'result' ? -2 : -1);
  const previousResult = $('#previous-result');
  previousResult.hidden = !previous;
  if (previous) {
    previousResult.dataset.side = previous.result;
    setText($('#previous-winner'),previous.result === 'T' ? '和' : names[previous.result] + '勝');
    setText($('#previous-score'),`閒 ${previous.P} · 莊 ${previous.B}`);
  }
  setText($('#shoe'),String(state.shoe));
  const handInShoe = state.history.length + (state.phase === 'result' ? 0 : 1);
  setText($('#round'),String(state.shoeHand ?? (Object.hasOwn(state,'shoeSetup') ? handInShoe : state.round)));
  setText($('#online'),connected ? format((state.online || 0) + (state.botSeats || 0)) : '—');
}

function apply(next, sentAt) {
  if (state && noteScope(next) !== noteScope(state)) {
    state = undefined;
    drafts = [];
    locallyRevealed.clear();
    queuedConfirm = null;
    frameKey = finishedKey = historyKey = handKey = '';
    flightRound = 0;
  }
  if (state && (next.round < state.round || (next.round === state.round &&
      phases.indexOf(next.phase) < phases.indexOf(state.phase)))) return;
  if (state && phaseKey(state) === phaseKey(next) && next.elapsed < state.serverElapsed) return;
  if (state && phaseKey(state) === phaseKey(next) && next.phase === 'betting' &&
      (next.draftVersion < state.draftVersion ||
       (Object.keys(state.confirmed).length && !Object.keys(next.confirmed).length))) return;
  if (!state || !connected || performance.now()-syncedAt >= 2200) alreadyShownThrough = next.elapsed;
  else if (phaseKey(state) !== phaseKey(next)) alreadyShownThrough = -1;
  const continuous = Boolean(connected && state && performance.now()-syncedAt < 2200 && !document.hidden);
  if (continuous && state.round === next.round && state.phase === 'deal' && next.phase === 'player') {
    const lands = initialDeal.at(-1)[2] + dealFlightMs + (state.markerAt == null ? 0 : state.markerPause);
    // Older LAN shoes advance at 3.6s. Finish the four visible deliveries before
    // handing the cards over. The following poll still carries the real squeeze deadline.
    if (phaseElapsed() < lands) return;
  }
  const newPhase = continuous && phaseKey(state) !== phaseKey(next);
  const sameLiveRound = continuous && state.round === next.round;
  const live = sameLiveRound && canAnimate();
  if (!live || state.phase !== next.phase) {
    reference.toggleAttribute('data-dealer-nod', live && state.phase === 'betting' &&
      next.phase === 'deal' && next.elapsed < initialDeal[0][2]);
  }
  const settled = live && next.phase === 'result' && state.phase !== 'result';
  const previousPublicBets = state?.publicBets;
  const previousBalance = state?.balance;
  const accepted = sameLiveRound && !Object.keys(state.confirmed).length &&
    Object.keys(next.confirmed).length > 0;
  if (!state || next.round !== state.round) {
    joinedAfterClose = next.phase !== 'betting' && next.phase !== 'shoePrep' && !Object.keys(next.confirmed).length;
    drafts = [];
    betMessage = '';
    expiredDraft = uncertainBet = false;
    settling = undefined;
    pointTurns.clear();
    if (!Array.isArray(next.draftChips)) restoreDrafts(next);
  }
  if (!savingChips && next.phase === 'betting' && Array.isArray(next.draftChips) &&
      (!state || next.round !== state.round || next.draftVersion >= (state.draftVersion || 0))) {
    drafts = next.draftChips;
  }
  if (next.phase !== 'betting' && drafts.length) {
    expiredDraft = !Object.keys(next.confirmed).length;
    drafts = [];
  }
  if (Object.keys(next.confirmed).length && drafts.length) {
    drafts = [];
    writeRoundNote('draft',null);
  }
  if (uncertainBet) {
    // This fresh snapshot is authoritative, including rejection, edited chips
    // and a confirmation whose original response was lost.
    betMessage = '';
    uncertainBet = false;
  }
  const lastElapsed = state && phaseKey(state) === phaseKey(next) ? phaseElapsed() : 0;
  // The shoe reports which draw found the marker on its original 900 + 600n clock.
  // Place that same physical marker immediately before its card in the presentation.
  const markerIndex = next.phase === 'deal' && next.markerAt != null ? (next.markerAt-900)/600 : -1;
  const markerAt = initialDeal[markerIndex]?.[2] ?? next.markerAt;
  state = {...next,markerAt,serverElapsed:next.elapsed,elapsed:Math.max(next.elapsed,lastElapsed)};
  connected = true;
  syncedAt = performance.now();
  // A slow reply must not extend the server's cutoff or squeeze window.
  ends = Math.min(sentAt + next.remaining, syncedAt + Math.max(0,next.remaining - (state.elapsed - next.elapsed)));
  audioDesk.beginRound([state.session,state.shoe,state.round].join(':'),continuous && ['betting','shoePrep'].includes(next.phase));
  if (!continuous) audioDesk.unlock();
  if (newPhase) {
    audioDesk.cancelWaitingPeel();
    if (next.phase === 'betting') void audioDesk.announce('open','open');
    if (next.phase === 'deal') void audioDesk.announce('closed','closed');
    if (next.phase === 'shoePrep') void audioDesk.announce('shoe','shoe');
    resultToAnnounce = next.phase === 'result' ? phaseKey(next) : undefined;
  } else if (!continuous) resultToAnnounce = undefined;
  if (accepted) audioDesk.effect('receipt');
  const turns = renderHands(sameLiveRound);
  if (settled && turns?.length) {
    const reveal = {balance:previousBalance};
    settling = reveal;
    Promise.all(turns).then(() => {
      if (settling !== reveal) return;
      settling = undefined;
      presentTable(true);
    });
  }
  presentTable(settled && !settling);
  if (live && next.phase === 'betting' && previousPublicBets) animateIncomingChips(previousPublicBets,next.publicBets);
  syncSqueeze();
  if (accepted) playMotion($('#confirm'),'bet-confirmed',[{scale:.95},{scale:1}],170);
}

function presentTable(settled) {
  if (!settling) renderRoads(state.history,settled);
  renderPhase();
  renderOutcome(settling ? null : state.outcome);
  marketState();
  if (state.outcome && !settling && resultToAnnounce === phaseKey(state)) {
    resultToAnnounce = undefined;
    const {P,B,result,bankerPair,playerPair} = state.outcome;
    const clips = ['score-p-'+scoreRecording(state.open.P,P),'score-b-'+scoreRecording(state.open.B,B),
      result === 'T' ? 'tie' : 'win-'+result.toLowerCase()];
    if (bankerPair && playerPair) clips.push('pairs');
    else if (bankerPair) clips.push('pair-b');
    else if (playerPair) clips.push('pair-p');
    if (isLuckySix(state.outcome)) clips.push('lucky-'+state.open.B.length);
    if (Object.keys(state.confirmed).length) {
      const net = settledNet(state.confirmed);
      audioDesk.effect(net > 0 ? 'win' : net < 0 ? 'loss' : 'push');
    }
    void audioDesk.announce('result',...clips);
  }
  if (settled) {
    for (const badge of document.querySelectorAll('.hand:is([data-result="won"],[data-result="tie"]) .hand-result')) {
      playMotion(badge,'result-mark',[{opacity:.4,scale:.85},{opacity:1,scale:1}],260,100);
    }
    if (Object.keys(state.confirmed).length) playMotion($('#notice'),'settlement',[{translate:'0 4px',opacity:.4},{translate:'0 0',opacity:1}],240,120);
  }
}

// The running LAN shoe predates server-side turn reservations. Its companion
// keeps an accepted seat present through the original table's own deadline.
async function reserveLegacySeat(next) {
  const config = document.querySelector('meta[name="table-upgrade"]')?.dataset;
  const key = next.session + ':' + next.round;
  if (next.holdsSqueeze || !config?.reserve || location.port !== config.to || next.outcome ||
      !(next.confirmed.B || next.confirmed.P) || reserving || reservedRound === key || Date.now() < retrySeatAt) return;
  const url = new URL('/reserve/'+next.round,location.origin);
  url.port = config.reserve;
  reserving = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(),4500);
  try {
    const response = await fetch(url,{method:'POST',credentials:'include',keepalive:true,signal:controller.signal});
    if (response.ok) reservedRound = key;
  } catch { /* A later state update retries registration. */ }
  finally { clearTimeout(timeout); retrySeatAt = Date.now() + 2000; reserving = false; }
}

async function request(path, body, controller = new AbortController()) {
  const generation = syncGeneration;
    const screen={'/api/state':'desk','/api/bet':'bet','/api/done':'done'}[path];
    if (!screen) return;
    const {payload,sentAt}=await readDesk({screen,number:deskNumber,...(body||{})},controller);
    if (generation !== syncGeneration || controller.signal.aborted || document.hidden) {
      throw new DOMException('請重新同步','AbortError');
    }
    if (payload.login) { location.replace('/login?next='+encodeURIComponent(location.pathname)); return; }
    if (payload.resume) {
      location.replace(payload.resume);
      return;
    }
    if (payload.seatTicket && seatTicket !== payload.seatTicket) {
      seatTicket = payload.seatTicket;
      try { sessionStorage.setItem('baccarat.seat',seatTicket); } catch { /* In-memory seat remains usable. */ }
    }
    if (payload.state.refundedRound) $('.desk-limit small').textContent = '上局撤销 · 已退积分';
    else if ($('.desk-limit small').textContent.includes('已退积分')) $('.desk-limit small').textContent = '限紅';
    const nextGroup = groups[payload.state.phase];
    if (payload.state.canSqueeze && (!nextGroup || !Array.isArray(payload.state.squeeze) ||
        payload.state.squeeze.length !== (nextGroup[1] === 2 ? 1 : 2) ||
        !payload.state.squeeze.every(card => /^(A|[2-9]|10|[JQK])[♥♦♣♠]$/.test(card)))) {
      throw new Error('Waiting for the dealt cards');
    }
    const upgrade = document.querySelector('meta[name="table-upgrade"]');
    // The new entry serves this very same upstream shoe and cookies. Move a tab
    // between hands, when its origin-local draft or peel can safely stay behind.
    if (!body && upgrade?.dataset.live && location.port === upgrade.dataset.to &&
        !Object.keys(payload.state.confirmed).length && !drafts.length && !readRoundNote('draft',payload.state)?.bets?.length) {
      const next = new URL(location.href);
      next.port = upgrade.dataset.live;
      location.replace(next.href);
      return;
    }
    if (!body && !Object.hasOwn(payload.state,'shoeSetup') && location.port === upgrade?.dataset.from &&
        !(payload.state.phase === 'betting' && (drafts.length || readRoundNote('draft',payload.state)?.bets?.length)) &&
        (!Object.keys(payload.state.confirmed).length || (payload.state.phase === 'result' && payload.state.elapsed >= 3000))) {
      const next = new URL(location.href);
      next.port = upgrade.dataset.live || upgrade.dataset.to;
      location.replace(next.href);
      return;
    }
    // Keep the bookmarked address. An old hand stays interactive through settlement.
    if (!body && hostsLiveFrame &&
        !confirmedPending && !drafts.length && !readRoundNote('draft',payload.state)?.bets?.length &&
        (!Object.keys(payload.state.confirmed).length || (payload.state.outcome && payload.state.elapsed >= 3500))) {
      showingLiveFrame = true;
      suspendPolling();
      connected = false;
      state = undefined;
      clearInterval(animationTick);
      clearTimeout(retryFrameTimer);
      frame.remove();
      $('.table').hidden = true;
      const screen = document.createElement('iframe');
      screen.className = 'live-table-frame';
      screen.allow = 'autoplay';
      screen.title = '百家樂 ' + deskId + ' 桌台';
      screen.src = liveTable.href;
      document.body.append(screen);
      return;
    }
    if (hostsLiveFrame && !frame.hasAttribute('src')) loadDeckFrame();
    void reserveLegacySeat(payload.state);
    apply(payload.state,sentAt);
    finishExit();
    return payload.error;
}

function pauseTable() {
  audioDesk.silence();
  resultToAnnounce = undefined;
  if (connected) {
    state.elapsed = phaseElapsed();
    connected = false;
    clearFlights();
  }
  if (state) {
    renderPhase();
    syncSqueeze();
  } else setText($('#clock-caption'),'桌台重連中');
  marketState();
}

async function poll() {
  if (document.hidden || activePoll || showingLiveFrame) return;
  clearTimeout(pollTimer);
  const controller = new AbortController();
  activePoll = controller;
  try {
    await request('/api/state',undefined,controller);
    if (activePoll === controller) void reportDone();
  } catch (error) {
    if (activePoll === controller) {
      if (error.code==='HALL_ENDED'||error.code==='HALL_AUTH') activePoll=undefined;
      pauseTable();
    }
  } finally {
    if (activePoll === controller) {
      activePoll = undefined;
      pollTimer = setTimeout(poll,550);
    }
  }
}

function suspendPolling() {
  syncGeneration++;
  clearTimeout(pollTimer);
  activePoll?.abort();
  activePoll = undefined;
  savePeel();
  pauseTable();
}

function resync() {
  suspendPolling();
  if (!document.hidden) void poll();
}

function reconcileWager() {
  // A read that started before the write may still report the previous draft.
  // Discard it and only unblock input after a new read. Never replay a write.
  uncertainBet = true;
  queuedConfirm = null;
  resync();
}

function selectChip(value) {
  if (!canEditWager()) return;
  selected = value;
  betMessage = '';
  if (drafts.length) saveDrafts();
  marketState();
}

chips.forEach((value,index) => {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'chip';
  chip.dataset.chip = value;
  const token = document.createElement('span');
  token.className = 'chip-token';
  token.dataset.value = value;
  token.dataset.tone = index;
  const amount = document.createElement('b');
  amount.textContent = format(value);
  if (value >= 1000) {
    const compact = document.createElement('b');
    compact.className = 'short-denomination';
    compact.textContent = value >= 10000 ? value / 10000 + '萬' : value / 1000 + '千';
    token.append(compact);
  }
  token.append(amount);
  token.setAttribute('aria-hidden','true');
  chip.append(token);
  chip.setAttribute('aria-label',`選擇 ${format(value)} 籌碼`);
  chip.addEventListener('click', () => selectChip(value));
  $('#chips').append(chip);
});

function stepChip(step) {
  selectChip(chips[Math.max(0,Math.min(chips.length - 1,chips.indexOf(selected) + step))]);
}
$('#chip-prev').addEventListener('click', () => stepChip(-1));
$('#chip-next').addEventListener('click', () => stepChip(1));

marketButtons.forEach(button => button.addEventListener('click', () => {
  if (!canEditWager()) return;
  const pending = sum(draftsByMarket());
  const limit = Math.min(tableMaximum,state.balance);
  if (pending + selected > limit) {
    audioDesk.effect('blocked');
    betMessage = (state.balance < tableMaximum ? '積分餘額不足' : '超出本局桌限') + ' · 還可下注 ' + format(limit - pending);
    marketState();
    return;
  }
  const bet = {key:button.dataset.bet,value:selected};
  drafts.push(bet);
  void syncChips();
  betMessage = '';
  marketState();
  audioDesk.effect('chip');
  chipFlight(bet);
}));
$('#undo').addEventListener('click', () => removeDrafts(false));
$('#clear').addEventListener('click', () => removeDrafts(true));
$('.select-table').addEventListener('click',event=>{
  if(drafts.length || savingChips || confirmedPending || uncertainBet || (state && !state.outcome && Object.keys(state.confirmed).length)){
    event.preventDefault();
    betMessage=drafts.length?'請先清空籌碼或等待開獎':'本局開獎後可換桌';
    marketState();
  }
});
$('.exit-floor')?.addEventListener('click', event => {
  event.preventDefault();
  if (drafts.length || savingChips) {betMessage='請先清空籌碼或等待開獎';marketState();return;}
  if (!connected && !confirmedPending && !uncertainBet) {
    void parent.bjlObserved.leave(window);
    return;
  }
  exitRequested = true;
  finishExit();
  if (exitRequested) marketState();
});
async function confirmBet() {
  if (!canEditWager() || !drafts.length || state.draftError) return;
  const submittedRound = phaseKey(state);
  confirmedPending = true;
  marketState();
  try {
    const error = await request('/api/bet', {session:state.session,round:state.round,versionDraft:state.draftVersion,bets:draftsByMarket()});
    if (phaseKey(state) === submittedRound) {
      betMessage = error || '';
      if (error) audioDesk.effect('blocked');
    }
  } catch (error) {
    if (phaseKey(state) === submittedRound) {
      if (error.status === 409) {
        betMessage = error.message;
        audioDesk.effect('blocked');
      }
      reconcileWager();
    }
  }
  finally { confirmedPending = false; marketState(); }
}
$('#confirm').addEventListener('click', () => {
  if (savingChips && isBetting() && drafts.length && !queuedConfirm && !state.draftError) {
    queuedConfirm = {session:state.session,round:state.round,bets:JSON.stringify(draftsByMarket())};
    marketState();
    return;
  }
  void confirmBet();
});

function finishDeliveryOnTouch() {
  for (const [node,motion] of arrivalFlights) if (node.ownerDocument === frame.contentDocument) motion.cancel();
}
let frameLoad = 0;
let retryFrameTimer;
function retryDeck() {
  frameKey = '';
  deck = undefined;
  deckFailures++;
  clearTimeout(retryFrameTimer);
  retryFrameTimer = setTimeout(loadDeckFrame,1000 * 2 ** Math.min(deckFailures - 1,3));
}
function loadDeckFrame() {
  clearTimeout(retryFrameTimer);
  if (document.hidden) {
    document.addEventListener('visibilitychange',loadDeckFrame,{once:true});
    return;
  }
  frame.src = frame.dataset.src;
}
async function connectFrame() {
  const load = ++frameLoad;
  clearTimeout(retryFrameTimer);
  try {
    const api = frame.contentWindow.tableCards;
    if (!api) throw new Error('Card display unavailable');
    await api.ready;
    if (load !== frameLoad) return;
    reference.style.setProperty('--deck-back',`url("${api.face(null)}")`);
    frame.contentDocument.addEventListener('pointerdown',finishDeliveryOnTouch,true);
    audioDesk.listenForGesture(frame.contentDocument);
    deck = api;
    deckFailures = 0;
  } catch {
    if (load !== frameLoad) return;
    retryDeck();
  }
  // A replacement frame has a fresh pair of card slots. Restore this hand's saved progress.
  frameKey = handKey = '';
  renderHands();
  syncSqueeze();
  if (state) {
    renderPhase();
    marketState();
  }
}
frame.addEventListener('load',connectFrame);
if (!hostsLiveFrame) loadDeckFrame();
addEventListener('resize',clearFlights);
document.addEventListener('visibilitychange',resync);
document.addEventListener('freeze',suspendPolling);
document.addEventListener('resume',resync);
addEventListener('pagehide',suspendPolling);
addEventListener('pageshow',event => { if (event.persisted) resync(); });
addEventListener('offline',resync);
addEventListener('online',resync);
reduceMotion.addEventListener('change',() => { if (reduceMotion.matches) clearFlights(); });
const animationTick = setInterval(() => {
  if (!state || !connected || document.hidden) return;
  if (performance.now()-syncedAt >= deskTimeout) {
    pauseTable();
    return;
  }
  const mode = $('.center-clock').dataset.mode;
  if (squeezeExpired() && !$('#squeeze-zone').inert) {
    renderPhase();
    marketState();
  } else if (state.markerAt != null && drawingMarker() !== (mode === 'marker')) {
    renderPhase();
    marketState();
  } else if (state.phase === 'shoePrep') renderPhase();
  else if (state.phase === 'betting' && mode === 'betting' && !isBetting()) {
    renderPhase();
    marketState();
  } else if (connected && state.phase === 'deal' && mode === 'sealed' && phaseElapsed() >= initialDeal[0][2]) {
    renderPhase();
  } else if (state.phase === 'betting' || state.canSqueeze) renderClock();
  if (state.phase === 'deal' || state.phase === 'result' || groups[state.phase]?.[1] === 2) renderHands();
  if (state.markerAt != null) renderTail();
  if (state.canSqueeze) syncSqueeze();
},110);
renderRoads([]);
renderHands();
void poll();
