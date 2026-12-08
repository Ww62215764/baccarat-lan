import { createProfile, closeBrowser, visualSource } from './test-browser-profile.mjs';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

const workspace = process.cwd();
const work = join(workspace,'work');
const profile = createProfile();
const mode = process.argv[2] || 'gpu';
const name = mode === 'baseline' ? 'standard-deck' : 'responsive-squeeze';
const source = visualSource(work,'macao-baccarat-' + name + '.html');
const app = (await readFile(source,'utf8')).replace('premultipliedAlpha:true});','premultipliedAlpha:true,preserveDrawingBuffer:true});');
const instrumented = app.replace('  if (globalThis.Tweak) {',[
  '  window.testCardTexture = {deckTexture,artwork,activeFace:() => peel?.renderer.face,state:() => ({seen:[...(peel?.renderer.seen || [])],ready:peel?.ready}),',
  '    benchmark(){',
  '      const card=get("[data-squeeze]");const geometry=cardGeometry(card);const {width:w,height:h}=geometry;',
  '      const grab={x:w*.79,y:h*.65};const batch=()=>{for(let i=0;i<90;i++){const t=.12+.53*(i%30)/29; drawPeel(card,geometry,grab,{x:grab.x-w*t,y:grab.y-h*t*.32},false);}};',
  '      batch(); const samples=[];',
  '      for(let i=0;i<4;i++){const start=realNow();batch();samples.push((realNow()-start)/90);}',
  '      flattenCard(card);return samples.sort((a,b)=>a-b);',
  '    },',
  '    audit(cardName) {',
  '      const table = get(".deal");',
  '      const button = document.createElement("button");',
  '      button.className = "playing squeeze-card";',
  '      button.style.position = "absolute";',
  '      button.style.left = "calc(50% - 30px)";',
  '      button.style.top = "30px";',
  '      button.innerHTML = "<span class=peel-surface><canvas></canvas></span>";',
  '      table.append(button);',
  '      const saved = peel;',
  '      peel = {rotation:0,keyboard:null,ready:false};',
  '      mountCurl(button,cardName);',
  '      const geometry = cardGeometry(button);',
  '      const w = geometry.width;',
  '      const h = geometry.height;',
  '      const paths = [[[w-4,h/2],[-w,0]],[[4,h/2],[w,0]],[[w/2,4],[0,h]],[[w/2,h-4],[0,-h]],[[w/2,h/2],[w/2,-h/2]],[[w/2,h/2],[-w/2,h/2]]];',
  '      for (const [[x,y],[dx,dy]] of paths) {',
  '        for (const step of [.35,.52,.67,.83,.98,1.11]) drawPeel(button,geometry,{x,y},{x:x+dx*step,y:y+dy*step},true);',
  '      }',
  '      const result = {seen:peel.renderer.seen.size,expected:peel.renderer.pipSamples.length};',
  '      peel = saved;',
  '      button.remove();',
  '      return result;',
  '    }};',
  '  if (globalThis.Tweak) {'
].join('\n'));
const previousTest = await readFile(join(work,'check-macao-live.ps1'),'utf8');
const clock = previousTest.match(/\$clock = @'\r?\n([\s\S]+?)\r?\n'@/)[1];
const page = join(work,'responsive-squeeze-' + mode + '-check.html');
const disableGPU = mode === 'fallback' ? 'const context = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function(type,...options){return type === "webgl" ? null : context.call(this,type,...options);};' : '';
await writeFile(page,'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}</style><script>const realNow=performance.now.bind(performance);' + disableGPU + '</script>' + clock + instrumented);
const browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',[
  '--headless','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-first-run','--disable-extensions',
  '--remote-debugging-port=0','--window-size=1024,800','--user-data-dir=' + profile,
  pathToFileURL(page).href
],{windowsHide:true,stdio:'ignore'});
let socket;

try {
  let port;
  for (let attempt = 0; attempt < 40 && !port; attempt += 1) {
    try { port = (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]; }
    catch (error) { if (!['ENOENT','EBUSY'].includes(error.code)) throw error; await wait(150); }
  }
  assert(port,'Chrome debug port');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const target = pages.find(item => item.type === 'page' && item.url.includes('responsive-squeeze-' + mode));
  assert(target,'interactive page');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject) => {
    socket.addEventListener('open',resolve,{once:true});
    socket.addEventListener('error',reject,{once:true});
  });
  let serial = 0;
  const tasks = new Map();
  socket.addEventListener('message',event => {
    const {id,result,error} = JSON.parse(event.data);
    const task = tasks.get(id);
    if (!task) return;
    tasks.delete(id);
    if (error) task.reject(Error(error.message));
    else task.resolve(result);
  });
  const send = (method,params = {}) => new Promise((resolve,reject) => {
    const id = ++serial;
    tasks.set(id,{resolve,reject});
    socket.send(JSON.stringify({id,method,params}));
  });
  const evaluate = async expression => {
    const {result,exceptionDetails} = await send('Runtime.evaluate',{expression,returnByValue:true});
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const tick = elapsed => evaluate('advanceClock(' + elapsed + ')');
  const read = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').textContent');
  const capture = async name => {
    const {data} = await send('Page.captureScreenshot',{format:'png'});
    await writeFile(join(work,name),Buffer.from(data,'base64'));
  };
  const cardInfo = () => evaluate('(() => {const card=document.querySelector("[data-squeeze]"); if(!card)return null; const bounds=card.getBoundingClientRect();const canvas=card.querySelector("canvas");const copy=document.createElement("canvas");copy.width=canvas.width;copy.height=canvas.height;const ctx=copy.getContext("2d");ctx.drawImage(canvas,0,0);const data=ctx.getImageData(0,0,copy.width,copy.height).data;let red=0;let paper=0;for(let i=0;i<data.length;i+=4){if(data[i+3]>180){if(data[i]>130&&data[i+1]<70&&data[i+2]<110)red++;if(data[i]>220&&data[i+1]>214&&data[i+2]>194)paper++;}} return {bounds:bounds.toJSON(),angle:card.style.getPropertyValue("--turn")||"0deg",curl:card.dataset.curl,third:card.classList.contains("third"),renderer:canvas.dataset.renderer||"baseline",red,paper,frame:copy.toDataURL()};})()');
  const mouse = async (type,x,y,button = 'none',buttons = 0) => {
    await send('Input.dispatchMouseEvent',{type,x,y,button,buttons,clickCount:1});
    if (type === 'mouseMoved') await wait(25);
  };
  const touch = async (type,x,y) => {
    await send('Input.dispatchTouchEvent',{type,touchPoints:type === 'touchEnd' ? [] : [{x,y,id:1}]});
    if (type === 'touchMove') await wait(25);
  };
  const roundCount = async () => Number((await read('[data-history-count]')).match(/\d+/)[0]);
  const roadSnapshots = () => evaluate('Array.from(document.querySelectorAll(".road-panel .road-grid"),road=>road.getAttribute("aria-label"))');
  async function waitForFlat() {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (await evaluate('document.querySelector("[data-squeeze]")?.dataset.curl === "flat"')) return;
      await wait(45);
    }
    assert.fail('release animation did not return to flat');
  }
  const indicesHidden = face => evaluate('(() => {' +
    'const {deckTexture,activeFace}=window.testCardTexture; const c=' + JSON.stringify(face) + ';' +
    'const plain=deckTexture(c,{hideIndices:true}).picture; const printed=deckTexture(c).picture;' +
    'if(activeFace()!==plain) return false;' +
    'const hidden=plain.getContext("2d").getImageData(0,0,180,270).data;' +
    'const visible=printed.getContext("2d").getImageData(0,0,180,270).data;' +
    'let top=0,bottom=0,other=0; for(let i=0;i<hidden.length;i+=4){' +
    'if(hidden[i]===visible[i] && hidden[i+1]===visible[i+1] && hidden[i+2]===visible[i+2]) continue;' +
    'const x=(i/4)%180,y=Math.floor(i/4/180);' +
    'if(x<30&&y<77)top++;else if(x>=150&&y>=193)bottom++;else other++;}' +
    'return top>40&&bottom>40&&other===0;' +
    '})()');
  for (let attempt = 0; attempt < 30 && !(await evaluate('!!document.querySelector(".road-grid")')); attempt += 1) {
    await wait(100);
  }
  assert.equal(await evaluate('Object.keys(testCardTexture.artwork).length'),52);
  const seen = () => evaluate('testCardTexture.state()');
  assert.equal(await roundCount(),37);
  assert.equal(await evaluate('document.querySelector(".practice-dialog")'),null);
  const before = await roadSnapshots();
  await click('[data-deal]');
  await tick(15000 + 650 + 4 * 480);
  const covered = await cardInfo();
  assert(covered && covered.red === 0 && covered.curl === 'flat','the first round pauses with a flat back: ' +
    await read('[data-result]') + ' / ' + await read('[data-phase]') + ' / ' + await read('[data-seconds]'));
  assert.equal(covered.renderer,{baseline:'baseline',fallback:'canvas2d',gpu:'webgl'}[mode]);
  if (mode !== 'fallback') console.log(mode + ' draw CPU ms: ' + JSON.stringify(await evaluate('testCardTexture.benchmark()')));
  if (mode !== 'baseline') {
  assert(await indicesHidden('4♦'),'first active texture omits both indices and preserves all pips');
  assert.equal(await evaluate('document.querySelector("[data-show-card],.peel-cover,.peel-face")'),null,'no separate reveal control or layered cover');
  assert.equal(await evaluate('document.querySelector("[data-timer-time]").hidden'),true);
  await tick(61000);
  assert.deepEqual(await cardInfo(),covered,'no timeout reveals for the user');
  assert.equal(await roundCount(),37,'no early settlement');
  await click('[data-squeeze]');
  assert((await cardInfo())?.curl === 'flat','plain tap keeps card covered');
  await click('[data-turn]');
  await wait(200);
  assert((await cardInfo()).angle === '90deg' && (await cardInfo()).bounds.width > (await cardInfo()).bounds.height,'rotate before any drag');
  for (let count = 0; count < 3; count += 1) await click('[data-turn]');
  await wait(200);
  const {bounds} = await cardInfo();
  const dragFrom = async (x,y,dx,dy,shot) => {
    await mouse('mousePressed',x,y,'left',1);
    await mouse('mouseMoved',x + dx,y + dy,'none',1);
    const peek = await cardInfo();
    assert(peek.curl === 'bent' && peek.frame !== covered.frame,'drag from arbitrary position bends textured mesh');
    if (shot) await capture(shot);
    await mouse('mouseReleased',x + dx,y + dy,'left');
    await waitForFlat();
    assert((await cardInfo()).frame === covered.frame,'partial release curls back to its original shape');
    return peek;
  };
  const centerX = bounds.left + bounds.width * .49;
  const centerY = bounds.top + bounds.height * .47;
  const center = await dragFrom(centerX,centerY,-61,-52,'macao-responsive-' + mode + '-desktop.png');
  assert(center.paper > covered.paper,'the underside of the standard card is visible');
  const edge = await dragFrom(bounds.right - 5,bounds.bottom - 6,-27,-22);
  assert.notEqual(center.frame,edge.frame,'grip location changes the fold');
  const upward = await dragFrom(centerX,centerY,0,-40);
  const downward = await dragFrom(centerX,centerY,0,40);
  assert.notEqual(upward.frame,downward.frame,'opposite directions peel opposite sides');
  assert.equal(await roundCount(),37,'partial peeling does not continue play');
  await mouse('mousePressed',bounds.right - 5,centerY,'left',1);
  await mouse('mouseMoved',bounds.right - 5 - bounds.width * .90,centerY,'none',1);
  let current = await seen();
  assert(current.seen.length > 0 && current.seen.length < 4 && !current.ready,'a long edge drag cannot reveal a card while pips remain');
  await tick(1000);
  assert(await cardInfo(),'stays on the held hand');
  await mouse('mouseReleased',bounds.right - 5 - bounds.width * .90,centerY,'left');
  const retained = current.seen.length;
  await wait(220);
  assert.equal((await seen()).seen.length,retained,'returning the sheet preserves seen pips');
  await mouse('mousePressed',bounds.left + 5,centerY,'left',1);
  for (const part of [.35,.62,.89,.98,1.12]) await mouse('mouseMoved',bounds.left + 5 + bounds.width * part,centerY,'none',1);
  current = await seen();
  assert(current.seen.length === 4 && current.ready,'opposite edge completes the set: ' + JSON.stringify(current));
  await tick(180);
  assert.equal(await cardInfo(),null,'reveal follows the completed set');
  await mouse('mouseReleased',bounds.left + 5 + bounds.width * 1.12,centerY,'left');
  assert.equal(await read('[data-score="P"]'),'5');
  assert.equal(await cardInfo(),null);

  await tick(2 * 740);
  assert((await cardInfo())?.third,'automatic dealing pauses for your third card');
  assert(await indicesHidden('7♠'),'exact reported seven stays unindexed in the active mesh');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:820,deviceScaleFactor:1,mobile:true});
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  await click('[data-turn]');
  await wait(200);
  await evaluate('document.querySelector("[data-squeeze]").scrollIntoView({block:"center"})');
  const third = (await cardInfo()).bounds;
  const shortX = third.left + third.width * .60;
  const shortY = third.top + third.height * .43;
  await touch('touchStart',shortX,shortY);
  await touch('touchMove',shortX - third.width * .4,shortY + third.height * .21);
  assert((await cardInfo()).curl === 'bent','real touch drag from the interior of the rotated card');
  await capture('macao-responsive-' + mode + '-touch.png');
  await touch('touchEnd');
  await waitForFlat();
  assert.equal((await cardInfo()).curl,'flat','touch release restores card');
  assert.equal(await evaluate('document.querySelector("#jade-baccarat").scrollWidth <= document.querySelector("#jade-baccarat").clientWidth'),true,'mobile width fits');
  const paths = [
    [third.right - 5,shortY,-third.width,0],
    [third.left + 5,shortY,third.width,0],
    [shortX,third.top + 4,0,third.height],
    [shortX,third.bottom - 4,0,-third.height],
    [shortX,shortY,third.width * 1.15,0],
    [shortX,shortY,-third.width * 1.15,0]
  ];
  for (const [x,y,dx,dy] of paths) {
    await touch('touchStart',x,y);
    for (const part of [.35,.6,.9,1.05,1.18]) await touch('touchMove',x + dx * part,y + dy * part);
    const state = await seen();
    await touch('touchEnd');
    if (state.ready) break;
    await wait(220);
  }
  current = await seen();
  assert(current.seen.length === 7 && current.ready,'mobile seven auto reveals after all its pips: ' + JSON.stringify(current));
  await tick(180);
  assert.equal(await read('[data-score="P"]'),'2','full touch drag reveals third card after seven pips');
  assert(await evaluate('document.querySelector(\'img[alt="黑桃7"]\').getAttribute("src")===testCardTexture.deckTexture("7♠").url'),'seven appears as indexed art only after reveal');
  await tick(2 * 980);
  assert.equal(await read('[data-score="B"]'),'7','banker draw resumes automatically');
  assert.equal(await roundCount(),38,'automatic settlement after both peels');
  assert((await roadSnapshots()).every((value,index) => value !== before[index]),'all five roads receive settled result');
  assert.equal(await read('[data-balance]'),'5,000','first lead consumes no simulated chips');
  await tick(4500);
  assert.equal(await read('[data-round]'),'39');
  assert.equal(await evaluate('document.querySelector(\'[data-race="P"]\').parentElement.dataset.yours'),'false');
  for (const name of ['A♠','A♦','10♥','J♣','Q♥','K♦']) {
    const audit = await evaluate('testCardTexture.audit(' + JSON.stringify(name) + ')');
    assert.equal(audit.seen,audit.expected,'full exposure reachable on ' + name + ': ' + JSON.stringify(audit));
  }
  console.log('Passed 52 standard faces, hidden indices, early-drag blocking, accumulated visible pips, rotation and mobile touch, reveal after four and seven pips, automatic settlement and five roads.');
  }
} finally {
  socket?.close();
  await closeBrowser(browser,profile);
}
