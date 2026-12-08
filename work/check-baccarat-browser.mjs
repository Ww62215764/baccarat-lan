import { createProfile, closeBrowser } from './test-browser-profile.mjs';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const work = join(process.cwd(),'work');
const profile = createProfile();
const fixtureArgs = [join(work,'baccarat-browser-fixture.py')];
if (process.argv.includes('--banker-foreground')) fixtureArgs.push('--gateway');
const fixture = spawn('python',fixtureArgs,{windowsHide:true,stdio:['ignore','pipe','inherit']});
const fixturePort = await new Promise((resolve,reject) => {
  fixture.once('error',reject);
  fixture.once('exit',() => reject(new Error('fixture exited')));
  fixture.stdout.once('data',chunk => resolve(chunk.toString().trim()));
});
const origin = 'http://127.0.0.1:' + fixturePort;
const browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',[
  '--headless','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-first-run','--disable-extensions',
  ...(process.argv.includes('--audio-reload') ? ['--autoplay-policy='+ (process.argv.includes('--allow-autoplay') ? 'no-user-gesture-required' : 'document-user-activation-required')] : []),
  '--remote-debugging-port=0','--window-size=800,850','--user-data-dir=' + profile,'about:blank'
],{windowsHide:true,stdio:'ignore'});
let connection;
try {
  let port;
  for (let attempt = 0; attempt < 40 && !port; attempt += 1) {
    try { port = (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]; }
    catch (error) { if (!['ENOENT','EBUSY'].includes(error.code)) throw error; await sleep(150); }
  }
  assert(port,'Chrome debugging port');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  connection = new WebSocket(pages.find(item => item.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve,reject) => {
    connection.addEventListener('open',resolve,{once:true});
    connection.addEventListener('error',reject,{once:true});
  });
  let count = 0;
  const callbacks = new Map();
  connection.addEventListener('message',event => {
    const {id,result,error} = JSON.parse(event.data);
    const handler = callbacks.get(id);
    if (!handler) return;
    callbacks.delete(id);
    if (error) handler.reject(Error(error.message));
    else handler.resolve(result);
  });
  const send = (method,params = {}) => new Promise((resolve,reject) => {
    const id = ++count;
    callbacks.set(id,{resolve,reject});
    connection.send(JSON.stringify({id,method,params}));
  });
  const evaluate = async expression => {
    const {result,exceptionDetails} = await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  async function until(predicate,label) {
    for (let attempt = 0; attempt < 320; attempt += 1) {
      if (await predicate()) return;
      await sleep(35);
    }
    assert.fail(label);
  }
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:800,deviceScaleFactor:2,mobile:true});
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:4});
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`(() => {
    if (window === top) {
      window.motionLog = [];
      window.personalSounds = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function(...args) {
        const ms = Math.round((this.buffer?.duration || 0)*1000);
        if ([240,270,460].includes(ms) && this.context.state==='running') {
          personalSounds.push({ms,notice:document.querySelector('#notice')?.textContent});
        }
        return start.apply(this,args);
      };
    }
    const originalAnimate = Element.prototype.animate;
    Element.prototype.animate = function(frames,options) {
      const animation=originalAnimate.call(this,frames,options);
      if (options?.id) top.motionLog.push({id:options.id,road:this.closest('[data-road]')?.dataset.road});
      if (options?.id==='card-center' && top.checkCenterTouch) animation.playbackRate=.1;
      if (options?.id==='card-flip' && this.matches('#cards-B .third') && top.inspectLastFlip) animation.playbackRate=.3;
      return animation;
    };
  })();`});
  await send('Page.navigate',{url:origin});
  const wait = (script,label) => until(() => evaluate(script),label);
  const call = (path,body) => evaluate(`fetch("${path}",${JSON.stringify(body ? {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  } : {})}).then(r=>r.json())`);
  const pointFor = (selector, insideFrame=false) => evaluate(`(() => {
    const frame=document.querySelector('#squeeze'), inFrame=${insideFrame};
    const node=(inFrame ? frame.contentDocument : document).querySelector(${JSON.stringify(selector)});
    const frameRect=frame.getBoundingClientRect(), rect=node.getBoundingClientRect();
    return {x:rect.x+rect.width/2+(inFrame ? frameRect.x : 0),y:rect.y+rect.height/2+(inFrame ? frameRect.y : 0)};
  })()`);
  const touch = (type,touchPoints=[]) => send('Input.dispatchTouchEvent',{type,touchPoints});
  async function tapAt(point) {
    await touch('touchStart',[{...point,id:1}]);
    await touch('touchEnd');
  }
  const click = async (selector,insideFrame=false) => tapAt(await pointFor(selector,insideFrame));
  async function peelByTouch(index,tableSlot=index,side='P') {
    const hasFace=() => evaluate(`!!document.querySelectorAll('#cards-${side} .card')[${tableSlot}].querySelector('img')`);
    // A pip at the centre can still be covered at the far edge. Grip further in and continue the pull.
    for (const [near,far] of [[.05,.95],[.18,1.15]]) {
      const edges=[[near,.5,far,.5],[1-near,.5,1-far,.5],[.5,near,.5,far],[.5,1-near,.5,1-far]];
      for (const [x1,y1,x2,y2] of edges) {
        if (await hasFace()) return;
        const rect=await evaluate(`(() => {const frame=document.querySelector('#squeeze'), box=frame.getBoundingClientRect();
          const r=frame.contentDocument.querySelector('[data-squeeze="${index}"]').getBoundingClientRect();
          return {x:box.x+r.x,y:box.y+r.y,w:r.width,h:r.height};})()`);
        const at=t=>({x:rect.x+(x1+(x2-x1)*t)*rect.w,y:rect.y+(y1+(y2-y1)*t)*rect.h,id:1});
        await touch('touchStart',[at(0)]);
        for (const t of [.24,.5,.75,1]) await touch('touchMove',[at(t)]);
        await touch('touchEnd');
        await sleep(180);
      }
    }
    const view=await evaluate(`(() => {const frame=document.querySelector('#squeeze'), doc=frame.contentDocument;
      return {progress:frame.contentWindow.tableCards.progress(),phase:document.querySelector('#clock-caption').textContent,
        hint:doc.querySelectorAll('.card-hint')[${index}].textContent,hidden:document.querySelector('#squeeze-zone').hidden};
    })()`);
    assert(await hasFace(),'dragging card '+index+' on the table: '+JSON.stringify(view));
  }
  const capture = async name => {
    const {data} = await send('Page.captureScreenshot',{format:'png'});
    await writeFile(join(work,name),Buffer.from(data,'base64'));
  };
  const remote = await fetch(origin + '/api/state');
  const remoteCookie = remote.headers.get('set-cookie').split(';')[0];
  const passive = await fetch(origin + '/api/state');
  const passiveCookie = passive.headers.get('set-cookie').split(';')[0];
  async function spectator(path='/api/state',body,cookie=remoteCookie) {
    const r = await fetch(origin + path,{method:body ? 'POST' : 'GET',
      headers:{Cookie:cookie,'Content-Type':'application/json'},body:body && JSON.stringify(body)});
    return r.json();
  }
  async function joinTable() {
    const reply = await fetch(origin + '/api/state');
    const cookie = reply.headers.get('set-cookie').split(';')[0];
    const {state} = await reply.json();
    return {cookie,state};
  }
  const keeper = setInterval(() => { void spectator().catch(() => {}); void spectator('/api/state',undefined,passiveCookie).catch(() => {}); },1400);
  await send('Network.enable');
  const network = offline => send('Network.emulateNetworkConditions',{offline,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  async function checkBanker() {
    const foreground = process.argv.includes('--banker-foreground');
    await wait("document.querySelector('#clock-caption')?.textContent==='開靴燒牌'",'shoe opens');
    await wait("!document.querySelector('[data-bet=B]').disabled",'banker betting opens');
    await click('[data-bet=B]');
    await click('#confirm');
    await wait("document.querySelector('#stake-label').textContent==='已下注'",'confirmed banker receipt');
    assert.deepEqual((await call('/api/state')).state.confirmed,{B:100});
    const chipPoint = await pointFor('[data-chip="500"]');
    const chipHit = await evaluate(`document.elementFromPoint(${chipPoint.x},${chipPoint.y}).id`);
    assert.equal(chipHit,'chips','locked chip faces are painted artwork with no individual touch target');
    await tapAt(chipPoint);
    await tapAt(chipPoint);
    assert.equal(await evaluate('document.querySelector(".chip[aria-pressed=true]").dataset.chip'),'100');
    assert.equal(await evaluate('document.querySelector("#stake").textContent'),'100');
    if (foreground) {
      assert.equal((await spectator('/api/bet',{round:1,bets:{B:100}})).error,null);
      const [cookieName,viewerCookie] = passiveCookie.split('=');
      await send('Network.setCookie',{url:origin,name:cookieName,value:viewerCookie,path:'/'});
      await until(async () => (await call('/api/state')).state.confirmed.B===100,'normal polling restores the confirmed seat cookie');
      assert.deepEqual((await spectator('/api/state',undefined,passiveCookie)).state.confirmed,{});
      await evaluate(`(() => {
        const fetchTable = window.fetch.bind(window);
        window.latePackets = 0;
        window.finishedHands = [];
        window.fetch = async (path,opts) => {
          if (path==='/api/done') finishedHands.push(JSON.parse(opts.body).phase);
          const response = await fetchTable(path,opts);
          if (path!=='/api/state') return response;
          const payload=await response.clone().json();
          if (payload.state.phase!=='banker') return response;
          payload.state.open.B=[...payload.state.squeeze];
          if (latePackets<2) payload.state.squeeze=latePackets++ ? payload.state.squeeze.slice(0,1) : [];
          return new Response(JSON.stringify(payload),{headers:{'Content-Type':'application/json'}});
        };
        const cards = document.querySelector('#squeeze').contentWindow.tableCards;
        cards.start = () => { throw Error('simulate a failed first mobile card mount'); };
      })()`);
    }
    await wait("document.querySelector('#clock-caption').textContent==='閒家開牌'",'banker watches the player first');
    assert(await evaluate("document.querySelector('#squeeze-zone').hidden && document.querySelector('#notice').textContent.includes('輪到你咪莊')"));
    if (foreground) {
      await until(async () => (await spectator()).state.phase==='banker','both banker seats reach their turn');
      await spectator('/api/done',{round:1,phase:'banker'});
      await wait('window.latePackets===2','missing and partial private deals both arrived');
    } else {
      await network(true);
      // Other seats keep polling as this phone loses contact across the change of hand.
      await sleep(10500);
      assert.equal((await spectator()).state.phase,'banker','no one else can skip this bettor');
      await network(false);
    }
    const ready = count => `document.querySelector('#squeeze-zone')?.hidden===false && !document.querySelector('#squeeze-zone').inert &&
      document.querySelector('#squeeze')?.contentDocument?.querySelectorAll('[data-squeeze]').length===${count}`;
    await wait(ready(2),'both banker cards return after reconnect');
    assert(await evaluate(`getComputedStyle(document.querySelector('.dealer-breath')).animationPlayState==='paused' &&
      document.querySelector('.dealer-lids').getAnimations().length===0`),'the dealer stays still during a personal peel');
    if (foreground) {
      assert.deepEqual(await evaluate('window.finishedHands'),[],'receiving a packet cannot finish the hand');
      assert.equal(await evaluate("document.querySelectorAll('#cards-B .face').length"),0,'the other bettor and a failed first mount cannot expose either card');
    }
    assert.match(await evaluate("document.querySelector('#notice').textContent"),/^輪到你咪莊/);
    await peelByTouch(1,1,'B');
    await send('Page.reload');
    await wait(ready(1),'first reveal stays parked across refresh');
    await peelByTouch(0,0,'B');
    await wait("document.querySelector('#clock-caption').textContent==='閒家補牌'",'observe player supplement');
    await wait("document.querySelector('#clock-caption').textContent==='莊家補牌' && ("+ready(1)+")",'personal banker supplement arrives');
    if (foreground) await spectator('/api/done',{round:1,phase:'bankerThird'});
    assert.match(await evaluate("document.querySelector('#notice').textContent"),/^輪到你咪莊家第三張/);
    assert.deepEqual(await evaluate("document.querySelector('#squeeze').contentWindow.tableCards.progress().map(c=>c.rotation)"),[90]);
    await peelByTouch(0,2,'B');
    await wait("document.querySelector('#notice').textContent==='本局淨額 -100 積分'",'banker round settles once');
    console.log('Passed confirmed banker, both touch reveals, refresh, sideways third card and settlement.',
      foreground ? 'Also passed missing/partial packets, renderer restart and another banker finishing first.' : 'Also passed reconnect after 10.5s.');
  }
  async function checkPlayer() {
    for (const label of ['洗牌','切牌','插入黃卡','裝入牌靴','開靴燒牌']) {
      await wait(`document.querySelector('#clock-caption')?.textContent===${JSON.stringify(label)}`,label);
      assert(await evaluate(`document.querySelector('[data-bet=P]').disabled && document.querySelector('#squeeze-zone').hidden &&
        !document.querySelector('.shoe-scene').hidden && !document.querySelector('.road .mark')`));
    }
    await wait("document.querySelectorAll('.burn-count [data-burned]').length===3",'three cards enter the tray');
    await send('Page.reload');
    await wait("document.querySelectorAll('.burn-count [data-burned]').length>=3",'mid-burn refresh resumes in place');
    await network(true);
    await wait("document.querySelector('#clock-caption').textContent==='桌台重連中'",'burn pauses offline');
    const frozenBurn = await evaluate("document.querySelector('#shoe-action').textContent");
    await sleep(1100);
    assert.equal(await evaluate("document.querySelector('#shoe-action').textContent"),frozenBurn);
    assert(await evaluate("document.querySelector('.shoe-scene').getAnimations({subtree:true}).every(a=>a.playState==='paused')"),'pack and discard flights stop too');
    await network(false);
    assert(await evaluate("document.querySelector('.shoe-scene').getAnimations({subtree:true}).filter(a=>a.id==='shoe-burn').length===8"));
    await wait("document.querySelectorAll('.burn-count [data-burned]').length===8",'eight cards burned before opening');
    await wait('!document.querySelector(\'[data-bet="P"]\').disabled','betting controls load');
    assert.equal(await evaluate('document.querySelectorAll(".road-grid").length'),5);
    assert(await evaluate(`(() => {
      const mark=document.querySelector('.road-main .mark.T');
      return mark?.querySelector('.tie b')?.textContent==='2' &&
        getComputedStyle(mark).borderTopColor==='rgba(0, 0, 0, 0)' && mark.querySelector('.pp') && mark.querySelector('.bp');
    })()`),'opening ties show a green slash and count, with both pair marks');
    assert.equal((await spectator()).state.online,3);
    assert.equal((await spectator('/api/bet',{round:1,bets:{B:100}})).error,null);
    assert.equal(await evaluate('document.querySelector("#clock-caption").textContent'),'開始下注');
    assert(await evaluate('!motionLog.some(item=>item.id==="road-entry")'),'opening a table does not replay shoe history');
    assert(await evaluate('document.querySelector("#chip-prev").disabled'));
    await click('[data-chip="50000"]');
    assert(await evaluate('document.querySelector("#chip-next").disabled'));
    await click('[data-chip="100"]');
    const hitMarkets = () => evaluate(`(() => {const r=document.querySelector('.markets').getBoundingClientRect();
      return [[.19,.25],[.5,.25],[.8,.25],[.19,.75],[.5,.75],[.8,.75]].map(([x,y])=>
        document.elementFromPoint(r.x+x*r.width,r.y+y*r.height)?.closest('button')?.dataset.bet);
    })()`);
    const marketOrder = ['PP','S6','BP','P','T','B'];
    assert.deepEqual(await hitMarkets(),marketOrder);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-bet]')].map(button=>button.dataset.bet)"),marketOrder);
    for (const [width,height] of [[320,568],[393,675],[768,1024],[844,390],[844,320]]) {
      await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:2,mobile:true});
      assert(await evaluate(`(() => {const r=s=>document.querySelector(s).getBoundingClientRect();
        const clock=r('.center-clock'), label=r('#clock-caption'), markets=r('.markets'), play=r('.play');
        return !r('#hand-P').height && !r('#hand-B').height && clock.top>=play.top-1 &&
          Math.abs(clock.left+clock.width/2 - (play.left+play.width/2))<1 &&
          label.left>=clock.left && label.right<=clock.right && clock.bottom<=markets.top &&
          markets.top-clock.bottom<10 && markets.bottom<=r('.chips').top &&
          [...document.querySelectorAll('[data-bet]')].every(button=>button.getBoundingClientRect().height>=44);
      })()`),'betting reuses the empty hands for two rows of phone-sized touch targets below a centered timer');
      assert.deepEqual(await hitMarkets(),marketOrder);
      assert.deepEqual(await evaluate(`(() => {
        const hit=(x,y)=>document.elementFromPoint(x,y)?.closest('button')?.dataset.bet;
        const cells=[...document.querySelectorAll('[data-bet]')].map(b=>b.getBoundingClientRect());
        const vertical=[0,1,3,4].flatMap(i=>[-2,2].map(dx=>hit(cells[i].right+dx,cells[i].y+cells[i].height/2)));
        const horizontal=[0,1,2].flatMap(i=>[-2,2].map(dy=>hit(cells[i].x+cells[i].width/2,cells[i].bottom+dy)));
        return [...vertical,...horizontal];
      })()`),['PP','S6','S6','BP','P','T','T','B','PP','P','S6','T','BP','B'],'hits on both sides of each betting divider');
      assert(await evaluate(`(() => {
        for(const button of document.querySelectorAll('[data-bet]')){
          const o=button.querySelector('output'); o.textContent='100,000';
          const fits=[...button.querySelectorAll('b,small,output')].every(label=>{
            const r=label.getBoundingClientRect();
            return [r.left+1,r.right-1].every(x=>[r.top+1,r.bottom-1].every(y=>
              document.elementFromPoint(x,y)?.closest('[data-bet]')===button));
          });
          o.textContent=''; if (!fits) return false;
        }
        return true;
      })()`),'each name, payout condition and table-limit amount fits inside its own position');
      assert(await evaluate(`(() => {
        const box=s=>document.querySelector(s).getBoundingClientRect(), road=box('.road-main'), play=box('.markets');
        const desk=document.querySelector('.desk-status');
        return document.documentElement.scrollWidth===innerWidth && document.documentElement.scrollHeight===innerHeight &&
          Math.abs(box('.table').width-innerWidth)<1 && desk.scrollHeight<=desk.clientHeight+1 &&
          box('#confirm').height>=28 && box('.chips').height>=40 &&
          (innerWidth<innerHeight ? road.bottom<play.top && play.width>innerWidth*.9 : road.right<play.left && play.width>innerWidth*.45);
      })()`),'wager and chip targets fit the compact and landscape layouts');
    }
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:800,deviceScaleFactor:2,mobile:true});
    assert(await evaluate('document.documentElement.scrollHeight <= innerHeight && document.querySelector("#clock").closest(".hands") !== null'));
    const shown = await evaluate(`(() => {
      const board = document.querySelector('.reference').getBoundingClientRect();
      const market = document.querySelector('.markets').getBoundingClientRect();
      return {width:board.width,height:board.height,x:market.left+market.width*.22,y:market.top+market.height*.25};
    })()`);
    assert.equal(shown.width,390,'the fixed board fills the phone width');
    assert.equal(shown.height,800,'the board also fills the available phone height');
    assert(Math.abs(shown.y / shown.height - (756+232*.25)/1280) < .005,'the expanded wager accepts taps in the former card row');
    await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:shown.x,y:shown.y,id:1}]});
    await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await wait('document.querySelector("#stake").textContent === "100"','the reference image wager responds to touch');
    assert.equal(await evaluate('document.querySelector("[data-bet=PP] output").textContent'),'100');
    assert.equal(await evaluate('document.querySelector("#stake-label").textContent'),'待確認');
    assert(await evaluate('motionLog.some(item=>item.id==="chip-place")'),'the touched stake travels from the selected chip');
    await click('[data-chip="500"]');
    await click('[data-bet="P"]');
    await click('#undo');
    assert.equal(await evaluate('document.querySelector("#stake").textContent'),'100');
    await click('#clear');
    assert.equal(await evaluate('document.querySelector("#stake").textContent'),'0');
    assert.equal(await evaluate('motionLog.filter(item=>item.id==="chip-return").length'),2);
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    const beforeReduced = await evaluate('motionLog.length');
    for (const value of [100,500,1000,5000,10000,50000]) {
      const selector='[data-chip="'+value+'"]';
      await click(selector);
      assert.equal(await evaluate(`document.querySelector('${selector}').getAttribute('aria-pressed')`),'true');
    }
    await click('#chip-prev');
    assert.equal(await evaluate('document.querySelector(".chip[aria-pressed=true]").dataset.chip'),'10000');
    await click('#chip-next');
    assert.equal(await evaluate('document.querySelector(".chip[aria-pressed=true]").dataset.chip'),'50000');
    await click('[data-bet="P"]');
    await click('[data-bet="B"]');
    assert.equal(await evaluate('document.querySelector("#stake").textContent'),'50,000');
    assert.match(await evaluate('document.querySelector("#notice").textContent'),/餘額不足.*38,800/);
    await click('[data-chip="100"]');
    assert(!await evaluate('document.querySelector("#notice").textContent.includes("不足")'));
    await click('#clear');
    for (const market of ['P','T','B','PP','S6','BP']) {
      const selector='[data-bet="'+market+'"]';
      await click(selector);
      assert.equal(await evaluate(`document.querySelector('${selector} output').textContent`),'100');
    }
    assert.equal(await evaluate('document.querySelector("#stake").textContent'),'600');
    await click('#undo');
    assert.equal(await evaluate('document.querySelector("[data-bet=BP] output").textContent'),'');
    await click('#clear');
    assert(await evaluate('document.querySelector("#stake").textContent==="0" && document.querySelector("#confirm").disabled'));
    await click('[data-bet="T"]');
    await click('#undo');
    assert.equal(await evaluate('motionLog.length'),beforeReduced,'reduced motion updates wagers without flights');
    await send('Emulation.setEmulatedMedia',{features:[]});
    await click('[data-chip="100"]');
    await click('[data-bet="P"]');
    await click('#confirm');
    await wait('document.querySelector("#balance").textContent === "88,700"','confirmed bet');
    assert.equal(await evaluate('document.querySelector("#confirm").textContent'),'✓ 已確認');
    assert.equal(await evaluate('document.querySelector("#notice").textContent'),'閒 100','the receipt lists positions once confirmed');
    assert.equal(await evaluate('document.querySelector("#stake-label").textContent'),'已下注');
    await capture('baccarat-lan-mobile.png');
    const beforeJoin = (await spectator()).state;
    const duringBets = await joinTable();
    assert.equal(duringBets.state.round,beforeJoin.round);
    assert.equal(duringBets.state.phase,'betting');
    assert(duringBets.state.elapsed > 0 && duringBets.state.remaining <= beforeJoin.remaining);
    assert.equal((await spectator('/api/bet',{round:1,bets:{T:100}},duringBets.cookie)).error,null);
    await wait('document.querySelector("#clock-caption").textContent === "停止下注"','stop before the first card');
    assert.equal(await evaluate('document.querySelectorAll(".card.back").length'),0);
    await wait('document.querySelector("#clock-caption").textContent === "開始發牌"','initial deal');
    assert(await evaluate(`['#hand-P','#hand-B'].every(s=>document.querySelector(s).getBoundingClientRect().height>0)
      && getComputedStyle(document.querySelector('.markets')).display==='none'
      && [...document.querySelectorAll('.card:not(.back,.face)')].every(card=>getComputedStyle(card).visibility==='hidden')`),
      'hand panels return for dealing with no visible empty slots');
    await wait('document.querySelector(".flying-card") !== null','visible card leaves the shoe');
    await wait('document.querySelectorAll(".card.back").length >= 2','two backs appear');
    const duringDeal = await joinTable();
    assert.equal(duringDeal.state.phase,'deal');
    assert.deepEqual(duringDeal.state.open,{P:[],B:[]});
    assert((await spectator('/api/bet',{round:1,bets:{P:100}},duringDeal.cookie)).error);
    assert((await call('/api/bet',{round:1,bets:{B:100}})).error);
    await wait('document.querySelector("#clock-caption").textContent === "閒家咪牌"','player peels first');
    const readCards = 'document.querySelector("#squeeze").contentDocument';
    await wait(readCards + '.querySelectorAll("[data-squeeze]").length===2','two genuine curl cards');
    assert.equal(await evaluate(readCards + '.querySelector("[data-reset],[data-next],[data-collected]") !== null'),false,'live hands have no practice controls or duplicate rack');
    const duringSqueeze = await joinTable();
    assert.equal(duringSqueeze.state.phase,'player');
    assert(!duringSqueeze.state.canSqueeze && !duringSqueeze.state.squeeze.length);
    assert((await spectator('/api/done',{round:1,phase:'player'},duringSqueeze.cookie)).error);
    assert.equal(await evaluate('motionLog.filter(item=>item.id==="card-to-hand").length'),2,'both dealt backs travel to the bettor');
    assert.equal(await evaluate('document.querySelectorAll("#cards-P .back").length'),0,'the cards in hand have no duplicate in the dealt slots');
    await wait(`(() => {
      const box=selector=>document.querySelector(selector).getBoundingClientRect();
      return box('.tally').bottom < box('#hand-P').top && box('#hand-P').bottom < box('#squeeze-zone').top &&
        box('#squeeze-zone').bottom < box('.wallet').top && getComputedStyle(document.querySelector('.markets')).display==='none';
    })()`,'squeeze reuses the betting area while leaving the road, hand summary and credits visible');
    assert.deepEqual((await call('/api/state')).state.squeeze,['A♦','2♦']);
    assert.deepEqual((await spectator()).state.squeeze,[]);
    assert((await spectator('/api/done',{round:1,phase:'player'})).error);
    const viewing = (await spectator('/api/state',undefined,passiveCookie)).state;
    assert(!viewing.canSqueeze && viewing.squeeze.length === 0);
    assert((await spectator('/api/done',{round:1,phase:'player'},passiveCookie)).error);
    assert(await evaluate('scrollY===0 && document.documentElement.scrollHeight <= innerHeight'));
    assert(await evaluate(`(() => {
      const frame = document.querySelector('#squeeze');
      const outer = getComputedStyle(document.querySelector('#squeeze-zone'));
      const inner = frame.contentWindow.getComputedStyle(frame.contentDocument.querySelector('.touch-pad'));
      return outer.borderTopWidth === '0px' && outer.backgroundColor === 'rgba(0, 0, 0, 0)' && inner.backgroundColor === 'rgba(0, 0, 0, 0)';
    })()`),'no squeeze backdrop');
    const cardRect = await evaluate(`(() => {const frame=document.querySelector('#squeeze');
      const rect=frame.getBoundingClientRect(); const card=frame.contentDocument.querySelector('[data-squeeze="0"]').getBoundingClientRect();
      return {x:rect.x+card.left+7,y:rect.y+card.top+card.height*.5};})()`);
    assert(cardRect.y > 0 && cardRect.y < 800,'compact squeeze is visible without scrolling');
    await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...cardRect,id:1}]});
    await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:cardRect.x+37,y:cardRect.y-5,id:1}]});
    await wait(readCards + '.querySelector(\'[data-squeeze="0"]\').dataset.curl === "bent"','real touch bends the inline card');
    await capture('baccarat-lan-squeeze.png');
    await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await wait(readCards + '.querySelector(\'[data-squeeze="0"]\').dataset.curl === "flat"','inline card rebounds');
    await evaluate(`(() => { const card=${readCards}.querySelector('[data-squeeze="1"]');
      for(let i=0;i<6;i++) card.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'ArrowDown'}));
      card.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,key:'ArrowDown'}));
    })()`);
    const progress = () => evaluate("document.querySelector('#squeeze').contentWindow.tableCards.progress()");
    const angles = async () => (await progress()).map(card=>card.rotation);
    const rightTurn=await pointFor('[data-turn="1"]',true);
    // Older engines deliver the compatibility click as a MouseEvent without touch metadata.
    await evaluate(`(() => { const doc=${readCards};
      doc.addEventListener('click',event=>{
        if (!event.isTrusted || !event.target.closest('[data-turn]')) return;
        event.stopImmediatePropagation();
        event.target.dispatchEvent(new doc.defaultView.MouseEvent('click',{bubbles:true,detail:event.detail}));
      },{capture:true,once:true});
    })()`);
    await tapAt(rightTurn);
    assert.deepEqual(await angles(),[0,90],'one touch plus a compatibility click turns exactly once');
    for (const expected of [180,270,0]) {
      await tapAt(rightTurn);
      assert.deepEqual(await angles(),[0,expected]);
    }
    await touch('touchStart',[{...rightTurn,id:1}]);
    await touch('touchMove',[{x:rightTurn.x-25,y:rightTurn.y,id:1}]);
    await touch('touchEnd');
    assert.deepEqual(await angles(),[0,0],'sliding off cancels rotation');
    await touch('touchStart',[{...rightTurn,id:1}]);
    await touch('touchCancel');
    assert.deepEqual(await angles(),[0,0],'interrupted touch cancels rotation');
    const leftHold={...await pointFor('[data-squeeze="0"]',true),id:1};
    await touch('touchStart',[leftHold]);
    await touch('touchStart',[leftHold,{...rightTurn,id:2}]);
    await touch('touchEnd');
    assert.deepEqual(await angles(),[0,90],'a second finger turns only the free card');
    const leftTurn=await pointFor('[data-turn="0"]',true);
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...leftTurn,button:'left',clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',...leftTurn,button:'left',clickCount:1});
    assert.deepEqual(await angles(),[90,90],'physical mouse click turns only the left card');
    await evaluate(readCards + '.querySelector(\'[data-turn="0"]\').focus()');
    for (const [key,code,vk,expected] of [['Enter','Enter',13,180],[' ','Space',32,270],['Enter','Enter',13,0]]) {
      await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:vk,text:key==='Enter' ? '\r' : ' '});
      await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:vk});
      assert.deepEqual(await angles(),[expected,90],'focused keyboard button turns once');
    }
    await wait(`(() => {const doc=${readCards};const card=doc.querySelector('[data-squeeze="1"]');
      const rect=card.getBoundingClientRect(); return rect.width>rect.height &&
        !card.querySelector('.peel-surface').getAnimations().length;})()`,'right card settles horizontally after a quarter turn');
    const beforeRefresh = await progress();
    assert(beforeRefresh[1].seen.length>0 && beforeRefresh[1].rotation===90);
    await evaluate("document.cookie='pause_cards=1; Path=/squeeze'");
    await send('Page.reload');
    await wait("document.querySelector('#clock-caption')?.textContent==='牌面重試中'",'an unavailable squeeze surface reports a retry during the hand');
    await evaluate("document.cookie='pause_cards=; Path=/squeeze; Max-Age=0'");
    await wait(readCards + '.querySelectorAll("[data-squeeze]").length===2','two cards return after refresh');
    assert.deepEqual(await progress(),beforeRefresh,'both card orientations and seen pips survive a refresh');
    await network(true);
    await wait("document.querySelector('#squeeze-zone').inert",'disconnected squeeze locks');
    await network(false);
    await wait("!document.querySelector('#squeeze-zone').inert",'same active squeeze is unlocked by a new snapshot');
    assert.deepEqual(await progress(),beforeRefresh);
    await send('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:2,mobile:true});
    assert(await evaluate(`(() => {const r=s=>document.querySelector(s).getBoundingClientRect();
      const frame=document.querySelector('#squeeze');const card=frame.contentDocument.querySelector('[data-squeeze]');
      return r('.roads').right<=r('#squeeze-zone').left && r('#squeeze-zone').bottom<r('.wallet').top &&
        !document.querySelector('#clock').hidden && card.getBoundingClientRect().height>100;
    })()`),'landscape squeeze fits the right side and keeps its countdown');
    await evaluate('window.checkCenterTouch=true');
    for (const index of [1,0]) {
      await peelByTouch(index);
      if (index===1) {
        await wait('document.querySelectorAll("#cards-P .face").length===1 && document.querySelectorAll("#cards-P .card")[1].querySelector("img").alt==="2♦"','second card parks in its own table slot');
        assert.equal(await evaluate('document.querySelector("#points-P").textContent'),'–');
        await wait('motionLog.some(item=>item.id==="card-park")','revealed face travels to its own slot');
        const touch = await evaluate(`(() => {
          const frame=document.querySelector('#squeeze'), rect=frame.getBoundingClientRect();
          const card=frame.contentDocument.querySelector('[data-squeeze="0"]').getBoundingClientRect();
          return {x:rect.x+card.x+card.width*.5,y:rect.y+card.y+card.height*.5,id:1};
        })()`);
        await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[touch]});
        const centerMotion = readCards + '.getAnimations().find(a=>a.id==="card-center")';
        assert.equal(await evaluate(centerMotion + '?.playState'),'paused','remaining card stays under the finger during centering');
        await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        assert.equal(await evaluate(centerMotion + '?.playState'),'running','centering resumes when released');
        await evaluate(centerMotion + '.playbackRate=1');
        await send('Emulation.setDeviceMetricsOverride',{width:390,height:800,deviceScaleFactor:2,mobile:true});
        await send('Page.reload');
        await wait(`document.querySelector('#cards-P .face img')?.alt==='2♦' &&
          ${readCards}.querySelector('[data-squeeze="0"]') && !${readCards}.querySelector('[data-squeeze="1"]')`,'refresh restores the parked card and keeps the other covered');
      }
    }
    await wait('document.querySelector("#clock-caption").textContent === "莊家開牌"','player bettor observes the banker');
    assert(await evaluate('document.querySelector("#squeeze-zone").hidden'));
    for (const phase of ['banker','playerThird','bankerThird']) {
      await until(async () => (await spectator()).state.phase === phase,'shared '+phase);
      if (phase === 'playerThird') {
        await wait(`(() => {const card=${readCards}.querySelector('[data-squeeze]');
          if (!card || document.querySelector('#squeeze-zone').hidden) return false;
          const rect=card.getBoundingClientRect(); return rect.width > rect.height;
        })()`,'one supplement card starts sideways');
        assert.deepEqual((await spectator()).state.squeeze,[]);
        assert.deepEqual(await angles(),[90],'third card starts sideways');
        await click('[data-turn="0"]',true);
        assert.deepEqual(await angles(),[180],'third card also turns exactly once');
        await peelByTouch(0,2);
      } else {
        const own = await call('/api/state');
        assert(!own.state.canSqueeze && own.state.squeeze.length === 0);
        if (phase==='bankerThird') {
          await wait('document.querySelector("#cards-B .third.back") !== null','spectator sees the last card face-down');
          await evaluate('window.inspectLastFlip=true');
        }
        await spectator('/api/done',{round:1,phase});
      }
    }
    await wait('document.querySelector("#clock-caption").textContent === "開牌中"','final card turns before the result');
    await sleep(600);
    assert(await evaluate(`!document.querySelector('.hand[data-result]') && document.querySelector('#balance').textContent==='88,700' &&
      document.querySelector('#points-B').textContent==='5' && document.querySelectorAll('.road-beads .mark').length===2 &&
      document.querySelector('#round-detail').hidden`),'a poll during the final flip cannot reveal the score, result, wallet or road early');
    await wait('document.querySelector("#clock-caption").textContent === "閒家勝"','settlement in the UI');
    assert.equal(await evaluate('document.querySelector("#round-detail").textContent'),'閒補一張 · 莊補一張');
    assert.match(await evaluate('document.querySelector("#previous-result").textContent'),/^上局和/,'desk still reports the previous completed hand');
    assert.equal(await evaluate('document.querySelector("#balance").textContent'),'88,900');
    assert.equal(await evaluate('document.querySelector("#notice").textContent'),'本局淨額 +100 積分');
    assert.deepEqual(await evaluate('personalSounds'),[{ms:460,notice:'本局淨額 +100 積分'}],
      'the winning player hears one credit cue when the balance settles, including after a mid-hand reload');
    assert(await evaluate('motionLog.some(item=>item.id==="card-flip") && motionLog.some(item=>item.id==="hand-score")'),'public reveals flip with the score');
    assert.deepEqual(await evaluate('motionLog.filter(item=>item.id==="road-entry").map(item=>item.road).sort()'),['beads','big'],'only updated roads animate');
    assert.equal(await evaluate('motionLog.filter(item=>item.id==="settlement").length'),1,'settlement plays once');
    assert.deepEqual(await evaluate(`['P','B'].map(side=>{
      const panel=document.querySelector('#hand-'+side);
      return [panel.dataset.result,panel.querySelector('.hand-result').textContent,panel.querySelector('.points').textContent];
    })`),[['won','勝','7'],['lost','負','1']]);
    assert(await evaluate(`Array.from(document.querySelectorAll('.card.face:not(.third)')).every(slot=>{
      const rect=slot.getBoundingClientRect();
      return rect.height >= 85 && Math.abs(rect.height / rect.width - 1.5) < .05 &&
        getComputedStyle(slot.querySelector('img')).objectFit === 'contain';
    })`),'enlarged portrait cards show their full face');
    assert.equal(await evaluate('document.querySelector(".reference").dataset.layout'),'hands');
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("#cards-P .card-value"), item=>item.textContent)'),['A♦','2♦','4♦']);
    await capture('baccarat-lan-result-full-width.png');
    // Reopen the result on a legacy table without a locally saved opening balance.
    const legacy = await send('Page.addScriptToEvaluateOnNewDocument',{source:`if (window===top) {
      localStorage.removeItem('baccarat.confirmedBalance');
      const request=window.fetch.bind(window);
      window.fetch=async (...args)=>{
        const response=await request(...args);
        if (args[0]!=='/api/state') return response;
        const payload=await response.json(); delete payload.state.net;
        return new Response(JSON.stringify(payload),{status:response.status});
      };
    }`});
    await send('Page.reload');
    await wait('document.querySelector("#notice")?.textContent === "本局淨額 +100 積分"','a returning player sees their net on both table versions');
    await send('Page.removeScriptToEvaluateOnNewDocument',{identifier:legacy.identifier});
    assert(await evaluate('!motionLog.some(item=>["settlement","road-entry","card-flip","card-park"].includes(item.id))'),'refresh shows the result without replaying historical moves');
    assert.deepEqual(await evaluate('personalSounds'),[],'refresh on the paid hand never replays personal credit');
    assert.equal(await evaluate('document.querySelectorAll(".road-main .mark").length'),1);
    assert.equal(await evaluate('document.querySelectorAll(".road-beads .mark").length'),3);
    assert(await evaluate(`(() => {
      const last=document.querySelector('.road-main [data-latest]');
      return last?.dataset.column==='0' && last.querySelector('.mark.P .tie b')?.textContent==='2';
    })()`),'the first win shares the opening tie cell, with the newest cell emphasized');
    assert.deepEqual((await spectator()).state.open,{P:['A♦','2♦','4♦'],B:['2♣','3♣','6♥']});
    assert(await evaluate(`Array.from(document.querySelectorAll('.card.third.face')).every(slot=>{
      const rect=slot.getBoundingClientRect(); return rect.width>rect.height;
    })`),'third cards lie sideways in the table slots');
    await wait('document.querySelector(".discard-stack .discard-card img") !== null','settled faces start gathering on the felt');
    assert(await evaluate(`(() => {
      const stack=document.querySelector('.discard-stack'), packets=[...stack.children];
      const motions=stack.getAnimations({subtree:true}), times=motions.map(a=>a.currentTime);
      const seek=t=>motions.forEach(a=>{a.pause();a.currentTime=t;});
      const center=node=>{const r=node.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2];};
      const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
      const faces=packets.flatMap(p=>[...p.children]);
      const singleCarrier=motions.filter(a=>a.id==='discard-to-tray').length===1;
      seek(355);
      const squared=packets.length===2 && packets.every(p=>p.children.length===3 &&
        [...p.children].every(c=>distance(center(c),center(p.firstElementChild))<7));
      const separate=distance(center(faces[0]),center(faces[3]))>50;
      seek(705);
      const merged=faces.every(c=>distance(center(c),center(faces[0]))<9);
      const clearOfScore=faces.every(c=>c.getBoundingClientRect().top > document.querySelector('#points-P').getBoundingClientRect().bottom);
      seek(1190);
      const inTray=faces.every(c=>distance(center(c),center(document.querySelector('#discard-tray')))<8);
      const faceDown=new DOMMatrix(getComputedStyle(stack).transform).m33<0 &&
        getComputedStyle(stack,'::after').backgroundImage.includes('url(');
      motions.forEach((a,i)=>{a.currentTime=times[i];a.play();});
      return singleCarrier && squared && separate && merged && clearOfScore && inTray && faceDown;
    })()`),'six cards square in two packets, merge, and reach the discard tray together');
    const duringResult = await joinTable();
    assert.equal(duringResult.state.phase,'result');
    assert.deepEqual(duringResult.state.outcome,(await spectator()).state.outcome);
    assert.equal(duringResult.state.balance,88800);
    assert((await send('Network.setCookie',{url:origin,name:'table_player',value:duringResult.cookie.slice(duringResult.cookie.indexOf('=')+1)})).success);
    const holdState = await send('Page.addScriptToEvaluateOnNewDocument',{source:`if (window===top) {
      const fetchState = window.fetch.bind(window);
      const entry = new Promise(resolve => { window.resumeEntry = resolve; });
      window.fetch = async (...args) => { if (args[0]==='/api/state') await entry; return fetchState(...args); };
    }`});
    await send('Page.reload');
    await wait("document.querySelector('.reference')?.dataset.layout==='connecting' && typeof window.resumeEntry==='function'",'entry waits for table state');
    assert(await evaluate("getComputedStyle(document.querySelector('.markets')).display==='none' && document.querySelector('#squeeze-zone').hidden"),'no betting or squeeze controls appear before syncing');
    await evaluate('window.resumeEntry()');
    await send('Page.removeScriptToEvaluateOnNewDocument',{identifier:holdState.identifier});
    await wait('document.querySelector("#notice")?.textContent === "本局已封盤 · 下局可下注"','late observer sees when they can participate');
    assert(await evaluate("!document.querySelector('.flying-card') && [...document.querySelectorAll('.card.face')].every(c=>getComputedStyle(c.parentElement).visibility==='hidden')"),'entering after collection does not replay it');
    await send('Emulation.setDeviceMetricsOverride',{width:320,height:568,deviceScaleFactor:2,mobile:true});
    await wait(`(() => {const board=document.querySelector('.reference').getBoundingClientRect();
      return board.left===0 && board.right===innerWidth && board.bottom<=innerHeight && document.documentElement.scrollHeight<=innerHeight;
    })()`,'short mobile fills its width without scrolling');
    await wait('!document.querySelector("#chip-next").disabled','observer enters next betting window');
    assert.equal((await spectator('/api/bet',{round:2,bets:{PP:100}},duringDeal.cookie)).error,null);
    await click('[data-bet="T"]');
    await send('Page.reload');
    await wait('document.querySelector("#stake-label")?.textContent==="待確認" && document.querySelector("#stake").textContent==="100"','same-round refresh restores only an unconfirmed draft');
    assert.equal(await evaluate('document.querySelector("#balance").textContent'),'88,800');
    await network(true);
    await wait('document.querySelector("#clock-caption").textContent === "桌台重連中" && document.querySelector("#confirm").disabled','offline feedback blocks submission');
    await network(false);
    await wait('!document.querySelector("#confirm").disabled && document.querySelector("#stake").textContent === "100"','reconnect restores the same draft');
    await wait('document.querySelector("#notice").textContent === "封盤前未確認 · 本局觀牌"','unconfirmed draft expires visibly');
    assert.equal(await evaluate('document.querySelector("#balance").textContent'),'88,800');
    assert(await evaluate('document.querySelector("#squeeze-zone").hidden'));
    await wait("!document.querySelector('#tail-flag').hidden && motionLog.some(m=>m.id==='draw-marker')",'yellow marker leaves the shoe before the next card');
    assert.equal(await evaluate("motionLog.filter(m=>m.id==='draw-marker').length"),1);
    assert(await evaluate(`(() => {
      const card=document.querySelector('.cut-card-flight'), a=card.getAnimations()[0], t=a.currentTime;
      const duration=a.effect.getTiming().duration, lip=document.querySelector('#cut-card-lip').getBoundingClientRect();
      a.pause(); a.currentTime=duration*.25;
      const first=card.getBoundingClientRect(), clip=getComputedStyle(card).clipPath;
      a.currentTime=duration*.55;
      const last=card.getBoundingClientRect();
      const held=clip===getComputedStyle(card).clipPath && clip.includes('45%') &&
        Math.hypot(first.x-last.x,first.y-last.y)<.1 && Math.hypot(last.x+last.width/2-lip.x,last.y+last.height/2-lip.y)<6;
      a.currentTime=t; a.play();
      return held && first.width>24 && getComputedStyle(document.querySelector('#tail-flag i')).opacity==='0';
    })()`),'a single large yellow card pauses half exposed at the shoe lip');
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await wait("!document.querySelector('.cut-card-flight') && getComputedStyle(document.querySelector('#tail-flag i')).opacity==='1'",'reduced motion immediately parks the yellow card at its label');
    await wait('document.querySelectorAll(".hand[data-result=tie]").length===2','both sides show the next tied hand with reduced motion');
    assert(await evaluate("!document.querySelector('#tail-flag').hidden && document.querySelectorAll('.road-beads .mark').length===4"),'tail hand settles and records its result before clearing');
    await wait("document.querySelector('.reference').dataset.layout==='shoe'",'second shoe starts after settlement');
    assert(await evaluate("document.querySelector('#shoe').textContent==='2' && document.querySelector('#tail-flag').hidden && !document.querySelector('.road .mark')"));
    await wait("document.querySelector('#clock-caption').textContent==='開靴燒牌'",'second shoe burns with reduced motion');
    assert(await evaluate("document.querySelector('.shoe-scene').getAnimations({subtree:true}).every(a=>a.playState==='paused')"));
    await wait('document.querySelector("#round").textContent==="1" && !document.querySelector("[data-bet=P]").disabled','first hand of the new shoe opens');
    assert(await evaluate('document.querySelector("#stake").textContent==="0" && document.querySelector("#confirm").disabled && document.querySelector("#balance").textContent==="88,800"'),'an expired draft never carries to a new hand');
    console.log('Passed mobile and landscape gold-line targets, six table-limit badges, draft and partial-squeeze refresh, final-flip settlement timing, tie, expiry, reconnect and existing table gestures.');
  }
  async function checkSpokenResults() {
    const {state:base} = await call('/api/state');
    await evaluate(`(() => {
      const realFetch=window.fetch.bind(window), base=${JSON.stringify(base)};
      window.handForAudio={...base,round:100,phase:'betting',shoeSetup:null,elapsed:0,remaining:30000};
      window.fetch=(url,opts)=>url==='/api/state' ? Promise.resolve(Response.json({state:handForAudio})) : realFetch(url,opts);
      const clips=JSON.parse(document.querySelector('#table-voice').textContent).clips;
      const start=AudioBufferSourceNode.prototype.start;
      window.spoken=[];
      window.tableEffects=[];
      AudioBufferSourceNode.prototype.start=function(...args) {
        if(this.buffer?.duration>20) {
          const key=Object.keys(clips).find(k=>Math.abs(clips[k][0]-args[1])<.0001);
          const cue={key,at:args[0],end:args[0]+args[2],rate:this.playbackRate.value,clock:document.querySelector('#clock').textContent,
            P:document.querySelector('#points-P').textContent,B:document.querySelector('#points-B').textContent};
          spoken.push(cue);
          this.addEventListener('ended',()=>{cue.finished=this.context.currentTime;},{once:true});
        } else if (this.buffer) {
          const samples=this.buffer.getChannelData(0);
          tableEffects.push({ms:Math.round(this.buffer.duration*1000),at:this.context.currentTime,clock:Number(document.querySelector('#clock').textContent),
            peak:samples.reduce((peak,s)=>Math.max(peak,Math.abs(s)),0),edge:Math.max(Math.abs(samples[0]),Math.abs(samples.at(-1)))});
        }
        return start.apply(this,args);
      };
    })()`);
    await wait("!document.querySelector('[data-bet=B]').disabled",'audio test table opens');
    await click('.desk-number');
    await wait("spoken.some(x=>x.key==='open')",'audio is unlocked and decoded');
    await click('[data-bet=B]');
    await click('#undo');
    await click('[data-bet=P]');
    await click('[data-bet=B]');
    await click('#clear');
    await click('[data-chip="50000"]');
    await click('[data-bet=B]');
    await click('[data-bet=B]');
    assert.deepEqual(await evaluate('tableEffects.map(e=>e.ms)'),[105,130,105,105,130,105,150],
      'each accepted chip, undo, multi-chip clear and insufficient balance has one distinct sound');
    await click('#undo');
    assert.equal(await evaluate('tableEffects.at(-1).ms'),130,'ordinary taps keep the sound on');
    await evaluate('handForAudio.confirmed={T:100}');
    await wait('tableEffects.some(e=>e.ms===180)','the accepted wager plays its receipt');
    await evaluate('Object.assign(handForAudio,{elapsed:24000,remaining:6000}); spoken.length=0');
    await wait("spoken.some(x=>x.key==='closed')",'countdown finishes and the dealer closes once');
    assert.deepEqual(await evaluate('tableEffects.filter(e=>[75,95].includes(e.ms)).map(e=>[e.clock,e.ms])'),
      [[5,75],[4,75],[3,75],[2,75],[1,95]],'only one tick per displayed final second, with a distinct final tap');
    assert.deepEqual(await evaluate('spoken.map(s=>s.key)'),['closed']);
    assert.equal(await evaluate("spoken[0].clock"),'01','the seal starts on the last displayed second');
    await wait("document.querySelector('.center-clock').dataset.mode==='sealed'",'the actual cutoff follows the voice');
    let round=100;
    async function show(phase, open, outcome, confirmed={}, net=null) {
      const remaining=phase==='betting' ? 30000 : 6000;
      await evaluate(`Object.assign(handForAudio,${JSON.stringify({phase,round,open,outcome,confirmed,net,elapsed:60,remaining})})`);
      await wait(`document.querySelector('.center-clock').dataset.mode===${JSON.stringify(phase)}`,phase+' appears');
    }
    await show('deal',{P:[],B:[]},null);
    await wait("spoken.filter(s=>s.key?.startsWith('deal-')).length===4",'all four card destinations are called');
    assert.deepEqual(await evaluate('spoken.map(s=>s.key)'),['closed','deal-p','deal-b','deal-p','deal-b']);
    await wait('spoken.length===5 && spoken.every(s=>s.finished>=s.end-.03)','closing and all four card calls play to their natural ends');
    assert(await evaluate('spoken[0].end-spoken[0].at>=1.2 && spoken[0].end-spoken[0].at<=1.5 && spoken[1].at>=spoken[0].end+.25 && spoken.every((s,i)=>s.rate===1 && (!i || s.at>=spoken[i-1].end+.035))'),
      'the complete seal precedes four separate unaccelerated destination calls');
    assert(await evaluate("spoken.every(s=>s.P==='–' && s.B==='–')"),'destination calls reveal no points');
    await show('playerThird',{P:['2♠','2♥'],B:['3♠','2♣']},null);
    await show('bankerThird',{P:['2♠','2♥','4♦'],B:['3♠','2♣']},null);
    await wait("spoken.some(s=>s.key==='third-b')",'banker supplement is called');
    assert.deepEqual(await evaluate("spoken.filter(s=>s.key?.startsWith('third-')).map(s=>s.key)"),['third-p','third-b']);
    const zero='K♣', card=n=>n===0 ? 'Q♦' : n===1 ? 'A♦' : n+'♦';
    const cases=Array.from({length:10},(_,n)=>({P:['9♠',zero],B:[card(n),zero],p:9,b:n}));
    cases.push({P:['2♠','2♥','4♦'],B:['3♠','2♣','4♣'],p:8,b:9},
      {P:['2♠','2♥','5♦'],B:['3♠','2♣','3♣'],p:9,b:8},
      {P:['4♠','4♥'],B:['3♠','3♣'],p:8,b:6,extras:['pair-b','pair-p'],bets:{B:100},net:-100,accent:240},
      {P:['2♠','3♥','K♦'],B:['3♠','3♣'],p:5,b:6,extras:['pair-b','lucky-2'],bets:{B:100},net:50,accent:460},
      {P:['2♠','2♥','K♦'],B:['3♠','3♣'],p:4,b:6,extras:['pair-b','pair-p','lucky-2'],bets:{P:5000,S6:100},accent:240},
      {P:['A♠','A♥','3♦'],B:['2♠','2♣','2♦'],p:5,b:6,extras:['pair-b','pair-p','lucky-3']},
      {P:['3♠','3♥'],B:['8♠','8♣'],p:6,b:6,extras:['pair-b','pair-p'],bets:{B:200},net:0,accent:270},
      {P:['3♠','3♥'],B:['8♠','8♣'],p:6,b:6,extras:['pair-b','pair-p'],bets:{T:100},accent:460},
      {P:['4♠','4♥'],B:['K♠','6♣'],p:8,b:6,extras:['pair-p']},
      {P:['2♠','3♥','K♦'],B:['Q♠','K♣','6♦'],p:5,b:6,extras:['lucky-3']});
    const paired=cards=>cards[0].slice(0,-1)===cards[1].slice(0,-1);
    for(const sample of cases) {
      const {P,B,p,b}=sample;
      round++;
      const bets=sample.bets || {};
      await show(bets.B ? 'player' : 'banker',{P:bets.B ? [] : P.slice(0,2),B:[]},null,bets);
      await evaluate('spoken.length=0');
      const result=p===b ? 'T' : p>b ? 'P' : 'B';
      const effectStart=await evaluate('tableEffects.length');
      await show('result',{P,B},{P:p,B:b,result,bankerPair:paired(B),playerPair:paired(P)},bets,sample.net);
      await wait('spoken.length>=3','both scores and the outcome are voiced');
      const parts=await evaluate('spoken');
      const accents=await evaluate(`tableEffects.slice(${effectStart}).filter(e=>[240,270,460].includes(e.ms))`);
      assert.deepEqual(accents.map(e=>e.ms),sample.accent ? [sample.accent] : [],'exactly the personal net outcome, spectators get none');
      if (accents.length) assert(parts[0].at>=accents[0].at+accents[0].ms/1000,'personal cue ends before the scores');
      const pointKey=(length,n)=>length===2 && n>=8 ? 'natural-'+n : 'pip-'+n;
      const extras=sample.extras ?? (paired(P) ? ['pair-p'] : []);
      const sideCalls=extras.includes('pair-b') && extras.includes('pair-p') ?
        ['pairs',...extras.filter(s=>s.startsWith('lucky-'))] : extras;
      assert.deepEqual(parts.map(x=>x.key),['score-p-'+pointKey(P.length,p),'score-b-'+pointKey(B.length,b),
        result==='T' ? 'tie' : 'win-'+result.toLowerCase(),...sideCalls]);
      assert(parts.every(x=>x.P===String(p)&&x.B===String(b)),'points sound only after both visible scores match');
      assert(parts.every((s,i)=>s.rate===1 && (!i || s.at>=parts[i-1].end+.1)),'all result phrases play at normal speed with breathing room');
      if (extras.length===3 && extras.includes('lucky-3')) {
        // Force a new betting window while the combined result is still speaking.
        await wait("spoken.find(s=>s.key==='win-b')?.finished>0",'the dealer has reached the side bets');
        round++;
        await show('betting',{P:[],B:[]},null);
        await wait("spoken.at(-1)?.key==='open'",'new betting call is enqueued');
        assert(await evaluate('spoken.at(-1).at>=spoken.at(-2).end+.05'),'new betting call waits for Lucky Six');
        await wait('spoken.length===6 && spoken.every(s=>s.finished>=s.end-.03)',
          'the whole combined result and next opening actually play, without an interrupted ending');
      }
    }
    await wait('tableEffects.some(e=>e.ms===1220)','card pickup sounds as the cards gather and reach the tray');
    const history=[
      {result:'P',P:6,B:3},{result:'T',P:6,B:6},{result:'B',P:4,B:7},
      {result:'B',P:3,B:6,bankerCards:2,bankerPair:true},{result:'B',P:4,B:6,bankerCards:3},
      {result:'B',P:2,B:6}
    ];
    round++;
    await evaluate(`handForAudio.history=${JSON.stringify(history)}`);
    await show('betting',{P:[],B:[]},null);
    const sixes='.road-beads [data-six]';
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('${sixes}')].map(m=>[m.textContent,m.dataset.six])`),
      [['6','2'],['6','3'],['6','']]);
    assert(await evaluate("document.querySelector('[data-total=S6]').textContent==='3' && !!document.querySelector('[data-six] .bp') && !document.querySelector('.road:not(.road-beads) [data-six]')"));
    await click('[data-six="3"]');
    assert(await evaluate("!document.querySelector('#road-note').hidden && document.querySelector('#road-note').textContent.includes('三張')"));
    await send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:2,mobile:true});
    assert(await evaluate("[...document.querySelectorAll('#tally>div')].every(el=>el.scrollWidth<=el.clientWidth+1)"),'seven statistics fit a narrow phone');
    round++;
    await evaluate(`Object.assign(handForAudio,{round:${round},phase:'shoePrep',shoe:2,history:[],elapsed:0,remaining:12600,shoeSetup:{cutAt:2600,insertAt:4100,loadAt:5200,burnAt:6500,burnStep:700,burnCount:8}})`);
    await wait('tableEffects.filter(e=>e.ms===480).length===2','both shuffle passes riffle once');
    const passes=await evaluate('tableEffects.filter(e=>e.ms===480)');
    assert(passes[1].at-passes[0].at>.68 && passes[1].at-passes[0].at<1.10,'the sounds follow the two visible shuffles');
    assert(await evaluate("document.querySelector('[data-total=S6]').textContent==='0' && !document.querySelector('[data-six]') && document.querySelector('#road-note').hidden"),'new shoe clears the sixes');
    await evaluate('Object.assign(handForAudio,{elapsed:7000,remaining:5600})');
    await wait("document.querySelector('#clock-caption').textContent==='開靴燒牌'",'advancing to burn deals no extra shuffle');
    assert.equal(await evaluate('tableEffects.filter(e=>e.ms===480).length'),2);
    assert(await evaluate('tableEffects.every(e=>e.peak>.02 && e.peak<.4 && e.edge<.001)'),'table sounds have headroom and click-free ends');
    assert.deepEqual(await evaluate('Array.from(new Set(tableEffects.map(e=>e.ms))).sort((a,b)=>a-b)'),
      [75,95,105,130,150,160,180,190,240,270,460,480,1220],'all thirteen table sounds were exercised');
    console.log('Passed closing, all dealing and settlement calls, thirteen effects, synchronized pickup and shuffle, Lucky Six beads, narrow-phone totals and shoe reset.');
  }
  async function checkAudioReload() {
    const {state:base}=await call('/api/state');
    const snapshot={...base,round:100,phase:'betting',shoeSetup:null,elapsed:1000,remaining:29000};
    await send('Page.addScriptToEvaluateOnNewDocument',{source:`(() => {
      if (self!==top) return;
      localStorage.setItem('baccarat.sound','off');
      window.audioVisit=Number(sessionStorage.getItem('qa-audio-visit'))+1;
      sessionStorage.setItem('qa-audio-visit',String(audioVisit));
      const fetchTable=window.fetch.bind(window);
      window.fetch=(u,o)=>u==='/api/state' ? Promise.resolve(Response.json({state:${JSON.stringify(snapshot)}})) : fetchTable(u,o);
      const start=AudioBufferSourceNode.prototype.start;
      window.opens=0;
      AudioBufferSourceNode.prototype.start=function(...args) {
        const value=start.apply(this,args);
        if (this.buffer?.duration>20 && this.context.state==='running') {
          const [offset]=JSON.parse(document.querySelector('#table-voice').textContent).clips.open;
          if(Math.abs(args[1]-offset)<.0001) opens++;
        }
        return value;
      };
    })()`});
    for (let visit=0;visit<2;visit++) {
      await send('Page.reload');
      await wait(`window.audioVisit===${visit+1} && document.querySelector('.center-clock')?.dataset.mode==='betting'`,'new document re-enters betting');
      if (!process.argv.includes('--allow-autoplay') && !await evaluate('opens')) await click('.desk-number');
      await wait("opens===1 && document.querySelector('#audio-hint').hidden",'one opening call after refresh');
      assert(await evaluate("!document.querySelector('#table-sound')"),'no mute control');
    }
    console.log('Two fresh entries restored audible play despite a stored legacy mute preference.');
  }
  try {
    if (process.argv.includes('--audio-cutoff')) {
      await wait("!document.querySelector('[data-bet=B]').disabled",'betting opens');
      await click('[data-bet=B]');
      await wait("document.querySelector('#clock-caption').textContent==='即將封盤' && !document.querySelector('#confirm').disabled",'final second still accepts confirmation');
      await click('#confirm');
      await wait("document.querySelector('#stake-label').textContent==='已下注'",'server confirms the final-second wager');
      await wait("document.querySelector('.center-clock').dataset.mode==='deal'",'dealing starts');
      const late=await spectator('/api/bet',{round:1,bets:{B:100}},passiveCookie);
      assert(late.error && !Object.keys(late.state.confirmed).length,'server rejects a new wager after cutoff');
      console.log('Real table accepted a confirmation at 01 and rejected a fresh wager after sealing.');
    } else if (process.argv.includes('--audio-reload')) await checkAudioReload();
    else if (process.argv.includes('--audio')) await checkSpokenResults();
    else if (process.argv.includes('--banker') || process.argv.includes('--banker-foreground')) await checkBanker();
    else await checkPlayer();
  } finally { clearInterval(keeper); }
} finally {
  connection?.close();
  await closeBrowser(browser,profile);
  fixture.kill();
}
