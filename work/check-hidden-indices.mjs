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
const source = visualSource(work,'macao-baccarat-hidden-indices.html');
const app = await readFile(source,'utf8');
const instrumented = app.replace('  if (globalThis.Tweak) {','  window.testCardTexture = {deckTexture,activeFace:() => peel?.renderer.face};\n  if (globalThis.Tweak) {');
const previousTest = await readFile(join(work,'check-macao-live.ps1'),'utf8');
const clock = previousTest.match(/\$clock = @'\r?\n([\s\S]+?)\r?\n'@/)[1];
const page = join(work,'hidden-indices-check.html');
await writeFile(page,'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}</style>' + clock + instrumented);
const browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',[
  '--headless','--disable-gpu','--no-first-run','--disable-extensions',
  '--remote-debugging-port=0','--window-size=1024,800','--user-data-dir=' + profile,
  pathToFileURL(page).href
],{windowsHide:true,stdio:'ignore'});
let socket;

try {
  let port;
  for (let attempt = 0; attempt < 40 && !port; attempt += 1) {
    try { port = (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]; }
    catch (error) { if (error.code !== 'ENOENT') throw error; await wait(150); }
  }
  assert(port,'Chrome debug port');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const target = pages.find(item => item.type === 'page' && item.url.includes('hidden-indices-check'));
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
  const cardInfo = () => evaluate('(() => {const card=document.querySelector("[data-squeeze]"); if(!card)return null; const bounds=card.getBoundingClientRect();const canvas=card.querySelector("canvas");const data=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;let red=0;let paper=0;for(let i=0;i<data.length;i+=4){if(data[i+3]>180){if(data[i]>130&&data[i+1]<70&&data[i+2]<110)red++;if(data[i]>220&&data[i+1]>214&&data[i+2]>194)paper++;}} return {bounds:bounds.toJSON(),angle:card.style.getPropertyValue("--turn")||"0deg",curl:card.dataset.curl,third:card.classList.contains("third"),red,paper,frame:canvas.toDataURL()};})()');
  const mouse = (type,x,y,button = 'none',buttons = 0) => send('Input.dispatchMouseEvent',{type,x,y,button,buttons,clickCount:1});
  const touch = (type,x,y) => send('Input.dispatchTouchEvent',{type,touchPoints:type === 'touchEnd' ? [] : [{x,y,id:1}]});
  const roundCount = async () => Number((await read('[data-history-count]')).match(/\d+/)[0]);
  const roadSnapshots = () => evaluate('Array.from(document.querySelectorAll(".road-panel .road-grid"),road=>road.getAttribute("aria-label"))');
  const indicesHidden = face => evaluate('(() => {' +
    'const {deckTexture,activeFace}=window.testCardTexture; const c=' + JSON.stringify(face) + ';' +
    'const plain=deckTexture(c,{hideIndices:true}).picture; const printed=deckTexture(c).picture;' +
    'if(activeFace()!==plain) return false;' +
    'const hidden=plain.getContext("2d").getImageData(0,0,210,298).data;' +
    'const visible=printed.getContext("2d").getImageData(0,0,210,298).data;' +
    'let top=0,bottom=0,other=0; for(let i=0;i<hidden.length;i+=4){' +
    'if(hidden[i]===visible[i] && hidden[i+1]===visible[i+1] && hidden[i+2]===visible[i+2]) continue;' +
    'const x=(i/4)%210,y=Math.floor(i/4/210);' +
    'if(x<42&&y<62)top++;else if(x>=168&&y>=236)bottom++;else other++;}' +
    'return top>40&&bottom>40&&other===0;' +
    '})()');
  for (let attempt = 0; attempt < 30 && !(await evaluate('!!document.querySelector(".road-grid")')); attempt += 1) {
    await wait(100);
  }
  assert.equal(await roundCount(),37);
  assert.equal(await evaluate('document.querySelector(".practice-dialog")'),null);
  const before = await roadSnapshots();
  await click('[data-deal]');
  await tick(15000 + 650 + 4 * 480);
  const covered = await cardInfo();
  assert(covered && covered.red === 0 && covered.curl === 'flat','the first round pauses with a flat back');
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
    await wait(235);
    assert.equal((await cardInfo()).frame,covered.frame,'partial release curls back to its original shape');
    return peek;
  };
  const centerX = bounds.left + bounds.width * .49;
  const centerY = bounds.top + bounds.height * .47;
  const center = await dragFrom(centerX,centerY,-36,-27,'macao-hidden-indices-desktop.png');
  assert(center.red > 0 && center.paper > covered.paper,'printed face is visible on the bent underside');
  const edge = await dragFrom(bounds.right - 5,bounds.bottom - 6,-27,-22);
  assert.notEqual(center.frame,edge.frame,'grip location changes the fold');
  const upward = await dragFrom(centerX,centerY,0,-40);
  const downward = await dragFrom(centerX,centerY,0,40);
  assert.notEqual(upward.frame,downward.frame,'opposite directions peel opposite sides');
  await dragFrom(bounds.left + 8,centerY,31,0);
  await dragFrom(centerX,bounds.top + 5,0,31);
  assert.equal(await roundCount(),37,'partial peeling does not continue play');
  await mouse('mousePressed',bounds.right - 5,centerY,'left',1);
  await mouse('mouseMoved',bounds.right - 5 - bounds.width * .97,centerY,'none',1);
  assert.equal(await cardInfo(),null,'full mouse drag reveals immediately, before release');
  await mouse('mouseReleased',bounds.right - 5 - bounds.width * .97,centerY,'left');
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
  await capture('macao-hidden-indices-touch.png');
  await touch('touchEnd');
  await wait(235);
  assert.equal((await cardInfo()).curl,'flat','touch release restores card');
  assert.equal(await evaluate('document.querySelector("#jade-baccarat").scrollWidth <= document.querySelector("#jade-baccarat").clientWidth'),true,'mobile width fits');
  await touch('touchStart',third.right - 5,shortY);
  await touch('touchMove',third.right - 5 - third.width * .95,shortY);
  assert.equal(await read('[data-score="P"]'),'2','full touch drag reveals third card automatically');
  assert(await evaluate('document.querySelector(\'img[alt="黑桃7"]\').getAttribute("src")===testCardTexture.deckTexture("7♠").url'),'seven appears as indexed art only after reveal');
  await touch('touchEnd');
  await tick(2 * 980);
  assert.equal(await read('[data-score="B"]'),'7','banker draw resumes automatically');
  assert.equal(await roundCount(),38,'automatic settlement after both peels');
  assert((await roadSnapshots()).every((value,index) => value !== before[index]),'all five roads receive settled result');
  assert.equal(await read('[data-balance]'),'5,000','first lead consumes no simulated chips');
  await tick(4500);
  assert.equal(await read('[data-round]'),'39');
  assert.equal(await evaluate('document.querySelector(\'[data-race="P"]\').parentElement.dataset.yours'),'false');
  console.log('Passed exact 7 case, two hidden corner indices, unchanged pips, indexed art on full reveal, automatic draws and five roads.');
} finally {
  socket?.close();
  await closeBrowser(browser,profile);
}
