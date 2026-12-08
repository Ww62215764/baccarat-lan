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
const source = visualSource(work,'macao-baccarat-table-peel.html');
const app = await readFile(source,'utf8');
const previousTest = await readFile(join(work,'check-macao-live.ps1'),'utf8');
const clock = previousTest.match(/\$clock = @'\r?\n([\s\S]+?)\r?\n'@/)[1];
const page = join(work,'table-peel-check.html');
await writeFile(page,'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}</style>' + clock + app);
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
  const target = pages.find(item => item.type === 'page' && item.url.includes('table-peel-check'));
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
  const cardInfo = () => evaluate('(() => {const card=document.querySelector("[data-squeeze]"); if(!card)return null; const bounds=card.getBoundingClientRect(); return {bounds:bounds.toJSON(),progress:Number(card.dataset.progress || 0),edge:card.dataset.edge,pips:card.querySelectorAll(".pip").length,rank:!!card.querySelector(".rank"),clip:getComputedStyle(card.querySelector(".peel-cover")).clipPath,third:card.classList.contains("third")};})()');
  const mouse = (type,x,y,button = 'none',buttons = 0) => send('Input.dispatchMouseEvent',{type,x,y,button,buttons,clickCount:1});
  const touch = (type,x,y) => send('Input.dispatchTouchEvent',{type,touchPoints:type === 'touchEnd' ? [] : [{x,y,id:1}]});
  const roundCount = async () => Number((await read('[data-history-count]')).match(/\d+/)[0]);
  const roadSnapshots = () => evaluate('Array.from(document.querySelectorAll(".road-panel .road-grid"),road=>road.getAttribute("aria-label"))');
  for (let attempt = 0; attempt < 30 && !(await evaluate('!!document.querySelector(".road-grid")')); attempt += 1) {
    await wait(100);
  }
  assert.equal(await roundCount(),37);
  assert.equal(await evaluate('document.querySelector(".practice-dialog")'),null);
  const before = await roadSnapshots();
  await click('[data-deal]');
  await tick(15000 + 650 + 4 * 480);
  const covered = await cardInfo();
  assert(covered && covered.pips === 4 && !covered.rank,'the first round pauses at the real four-pip second card');
  assert.equal(await evaluate('document.querySelector("[data-timer-time]").hidden'),true);
  await tick(61000);
  assert.deepEqual(await cardInfo(),covered,'no timeout reveals for the user');
  assert.equal(await roundCount(),37,'no early settlement');
  await click('[data-squeeze]');
  assert((await cardInfo())?.progress === 0,'plain tap does not flip the card');

  const {bounds} = covered;
  const cornerX = bounds.right - 6;
  const cornerY = bounds.bottom - 6;
  await mouse('mousePressed',cornerX,cornerY,'left',1);
  await mouse('mouseMoved',cornerX - bounds.width * .48,cornerY - bounds.height * .48,'none',1);
  const peek = await cardInfo();
  assert(peek.progress > .5 && peek.progress < .9 && !peek.rank && peek.clip !== covered.clip,'actual mouse drag gradually lifts corner');
  assert(await evaluate('Array.from(document.querySelectorAll(".deal .playing")).every(card => card.getBoundingClientRect().height >= 50)'),'adjacent cards keep their shape');
  await capture('macao-table-peel-corner.png');
  await mouse('mouseReleased',cornerX - bounds.width * .48,cornerY - bounds.height * .48,'left');
  assert((await cardInfo())?.progress === 0,'partial release covers it again');

  const edgeY = bounds.top + bounds.height * .48;
  await mouse('mousePressed',cornerX,edgeY,'left',1);
  await mouse('mouseMoved',cornerX - bounds.width * .47,edgeY,'none',1);
  assert((await cardInfo()).edge === 'side','long edge can be peeled separately');
  await mouse('mouseMoved',cornerX - bounds.width * .97,edgeY,'none',1);
  assert(await cardInfo(),'hold at the end does not flip early');
  await mouse('mouseReleased',cornerX - bounds.width * .97,edgeY,'left');
  assert.equal(await read('[data-score="P"]'),'5');
  assert.equal(await cardInfo(),null);

  await tick(2 * 740);
  assert((await cardInfo())?.third,'automatic dealing pauses for your third card');
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  const third = (await cardInfo()).bounds;
  const shortX = third.left + third.width * .48;
  const shortY = third.bottom - 6;
  await touch('touchStart',shortX,shortY);
  await touch('touchMove',shortX,shortY - third.height * .55);
  assert((await cardInfo()).edge === 'end' && (await cardInfo()).progress > .45,'real touch drag peels the short edge');
  await touch('touchMove',shortX,shortY - third.height * .96);
  await touch('touchEnd');
  assert.equal(await read('[data-score="P"]'),'2','third card reveals on touch release');
  await tick(2 * 980);
  assert.equal(await read('[data-score="B"]'),'7','banker draw resumes automatically');
  assert.equal(await roundCount(),38,'automatic settlement after both peels');
  assert((await roadSnapshots()).every((value,index) => value !== before[index]),'all five roads receive settled result');
  assert.equal(await read('[data-balance]'),'5,000','first lead consumes no simulated chips');
  await tick(4500);
  assert.equal(await read('[data-round]'),'39');
  assert.equal(await evaluate('document.querySelector(\'[data-race="P"]\').parentElement.dataset.yours'),'false');
  console.log('Passed in-round hold, mouse and touch peel, automatic draws, all roads, and regular competition after the introductory hand.');
} finally {
  socket?.close();
  await closeBrowser(browser,profile);
}
