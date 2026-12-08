import { createProfile, closeBrowser, visualSource } from './test-browser-profile.mjs';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const work = join(process.cwd(),'work');
const profile = createProfile();
const source = visualSource(work,'mobile-squeeze-lab.html');
const app = await readFile(source,'utf8');
const temp = join(profile,'mobile-squeeze-pair-check.html');
const instrumented = app.replace('  atlas.decode().then(() => {', `
  window.auditPair = () => ({
    layout:table.dataset.layout,
    nextHidden: get('[data-next]').hidden,
    cards: peels.map((peel,index) => ({
      seen: peel.renderer?.seen.size, goal: peel.renderer?.pipSamples.length,
      active: peel.contacts.size, pin: !!peel.gesture?.anchor, curl: peel.card?.dataset.curl,
      angle:peel.rotation, disabled:peel.turn.disabled,
      face: racks[index].querySelector('img')?.alt, backend: peel.renderer?.canvas.dataset.renderer,
      ready: peel.ready
    }))
  });
  atlas.decode().then(() => {`);
await writeFile(temp,'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}</style>' + instrumented);
const browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',[
  '--headless','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-first-run','--disable-extensions',
  '--remote-debugging-port=0','--window-size=800,850','--user-data-dir=' + profile,pathToFileURL(temp).href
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
    const {result,exceptionDetails} = await send('Runtime.evaluate',{expression,returnByValue:true});
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  async function until(predicate,label) {
    for (let attempt = 0; attempt < 45; attempt += 1) {
      if (await predicate()) return;
      await sleep(35);
    }
    assert.fail(label);
  }
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:800,deviceScaleFactor:2,mobile:true});
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:4});
  await send('Page.navigate',{url:pathToFileURL(temp).href});
  const state = () => evaluate('auditPair()');
  const bounds = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
  const card = index => bounds('[data-squeeze="' + index + '"]');
  const cardSurface = index => bounds('[data-squeeze="' + index + '"] .peel-surface');
  const point = (id,x,y) => ({id,x,y});
  const touch = async (type,...touchPoints) => {
    await send('Input.dispatchTouchEvent',{type,touchPoints});
    await sleep(38);
  };
  const click = async selector => {
    const rect = await bounds(selector);
    await touch('touchStart',point(9,rect.x + rect.width / 2,rect.y + rect.height / 2));
    await touch('touchEnd');
  };
  const capture = async name => {
    const {data} = await send('Page.captureScreenshot',{format:'png'});
    await writeFile(join(work,name),Buffer.from(data,'base64'));
  };
  const waitFlat = () => until(async () => (await state()).cards.every(item => !item.curl || item.curl === 'flat'),'all unrevealed cards settle');
  await until(async () => await evaluate('document.querySelectorAll("[data-squeeze]").length === 2'),'two usable cards');
  const fresh = await state();
  assert.deepEqual(fresh.cards.map(item => item.goal),[1,2]);
  assert.deepEqual(fresh.cards.map(item => item.backend),['webgl','webgl']);
  const first = await card(0);
  const second = await card(1);
  const turnSelector = index => '[data-turn="' + index + '"]';
  const angles = async () => (await state()).cards.map(item => item.angle);
  const centerY = rect => rect.top + rect.height / 2;
  const turn = await bounds(turnSelector(0));
  const turn2 = await bounds(turnSelector(1));
  assert(first.bottom <= second.top,'phone has two fixed rows');
  assert(first.right <= turn.left && second.right <= turn2.left,'each separate control clears the card');
  await capture('mobile-squeeze-pair-upright.png');

  const topGrip = point(1,first.left + 11,centerY(first));
  const bottomGrip = point(2,second.right - 11,centerY(second));
  const shiftTop = point(1,topGrip.x + 52,topGrip.y - 7);
  const shiftBottom = point(2,bottomGrip.x - 52,bottomGrip.y - 7);

  await touch('touchStart',topGrip);
  await touch('touchStart',topGrip,bottomGrip);
  await touch('touchMove',shiftTop,shiftBottom);
  await until(async () => (await state()).cards.every(item => item.curl === 'bent'),'both cards bend together');
  assert((await state()).cards.every(item => item.active === 1 && !item.pin && item.disabled));
  await capture('mobile-squeeze-pair-both-bent.png');
  await touch('touchEnd');
  await waitFlat();

  const pin = point(4,first.right - 11,centerY(first));
  await touch('touchStart',pin);
  await touch('touchStart',pin,topGrip);
  await touch('touchStart',pin,topGrip,bottomGrip);
  await touch('touchMove',pin,shiftTop,shiftBottom);
  await until(async () => {
    const {cards} = await state();
    return cards[0].pin && cards[0].active === 2 && cards[1].active === 1 && cards[1].curl === 'bent';
  },'pin the first card while bending the second');
  await touch('touchEnd');
  await waitFlat();

  await touch('touchStart',topGrip);
  await touch('touchMove',shiftTop);
  await until(async () => (await state()).cards[0].curl === 'bent','the top card is held');
  assert.deepEqual((await state()).cards.map(item => item.disabled),[true,false]);
  await evaluate('document.querySelector(\'[data-turn="1"]\').click()');
  assert.deepEqual(await angles(),[0,90]);
  assert.deepEqual(await card(0),first,'a turn never moves the card already held');
  const topWhileHeld = (await state()).cards[0];
  assert(topWhileHeld.active === 1 && topWhileHeld.curl === 'bent');
  await touch('touchMove',point(1,shiftTop.x + 14,shiftTop.y));
  assert.equal((await state()).cards[0].active,1,'the original gesture continues');
  await touch('touchEnd');
  await waitFlat();

  await click(turnSelector(0));
  assert.deepEqual(await angles(),[90,90]);
  const topSideways = await cardSurface(0);
  const bottomSideways = await cardSurface(1);
  assert(topSideways.width > topSideways.height && bottomSideways.width > bottomSideways.height);
  assert(topSideways.bottom < bottomSideways.top,'both rotated cards fit without touching');
  await click(turnSelector(1));
  assert.deepEqual(await angles(),[90,180]);
  assert.deepEqual(await cardSurface(0),topSideways,'turning the lower card does not change the upper card');
  await click(turnSelector(1));
  assert.deepEqual(await angles(),[90,270]);
  await capture('mobile-squeeze-pair-independent.png');

  // Keep the lower card held while the upper card is revealed and parked.
  const lowerBefore = await card(1);
  const lowerPin = point(2,lowerBefore.left + lowerBefore.width * .4,centerY(lowerBefore));
  const upper = await card(0);
  const upperGrip = point(1,upper.right - upper.width * .18,centerY(upper));
  await touch('touchStart',lowerPin);
  await touch('touchStart',lowerPin,upperGrip);
  for (const fraction of [.3,.52,.72,.92,1.08,1.2]) {
    await touch('touchMove',lowerPin,point(1,upperGrip.x - fraction * upper.width * .85,upperGrip.y));
    if ((await state()).cards[0].ready) break;
  }
  await until(async () => (await state()).cards[0].face === '方塊A','the first face reaches the rack while the second is held');
  assert.equal((await state()).layout,'pair','board waits until the other hand is free');
  assert.deepEqual(await card(1),lowerBefore,'parked first card does not move the card under the finger');
  assert.equal((await state()).cards[1].active,1);
  assert.equal((await bounds('[data-collected="0"] img')).width,38);
  assert((await bounds('[data-collected="0"] img')).bottom < (await bounds('.touch-pad')).top);
  await touch('touchEnd');
  await until(async () => (await state()).layout === 'single','the remaining card gets the board after release');
  const openSpace = await card(1);
  assert(openSpace.width > lowerBefore.width,'the remaining sideways card becomes larger');
  assert.deepEqual(await angles(),[90,270],'its chosen angle survives the move');
  assert((await state()).nextHidden);
  await capture('mobile-squeeze-pair-one-parked.png');

  async function revealRemaining() {
    const rect = await card(1);
    const y = centerY(rect);
    const x = rect.left + rect.width / 2;
    const w = rect.width;
    const h = rect.height;
    for (const [px,py,dx,dy] of [
      [rect.right - 7,y,-w,0],[rect.left + 7,y,w,0],
      [rect.right - w * .18,y,-w * .85,0],[rect.left + w * .18,y,w * .85,0],
      [x,rect.top + 8,0,h],[x,rect.bottom - 8,0,-h]
    ]) {
      await touch('touchStart',point(1,px,py));
      for (const fraction of [.25,.45,.67,.85,1,1.13]) {
        await touch('touchMove',point(1,px + fraction * dx,py + fraction * dy));
        if ((await state()).cards[1].ready) break;
      }
      await touch('touchEnd');
      if ((await state()).cards[1].ready) break;
      await waitFlat();
    }
    await until(async () => (await state()).cards[1].face === '方塊2','second card fully reveals');
  }
  await revealRemaining();
  assert.equal((await state()).layout,'finished');
  assert.deepEqual((await state()).cards.map(item => item.face),['方塊A','方塊2']);
  assert(!(await state()).nextHidden);
  await click('[data-next]');
  assert.deepEqual(await angles(),[0,0]);
  assert.equal((await state()).layout,'pair');
  assert((await state()).cards.every(item => !item.face && item.seen === 0));

  await click(turnSelector(0));
  await click('[data-reset]');
  assert.deepEqual(await angles(),[0,0]);
  assert((await state()).cards.every(item => item.curl === 'flat'));

  await send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:2,mobile:true});
  await until(async () => (await card(0)).width < first.width,'narrow phone resizes the cards');
  await click(turnSelector(0));
  await click(turnSelector(1));
  assert.deepEqual(await angles(),[90,90]);
  assert((await card(0)).right <= (await bounds(turnSelector(0))).left);
  assert((await card(1)).right <= (await bounds(turnSelector(1))).left);

  await send('Emulation.setDeviceMetricsOverride',{width:900,height:860,deviceScaleFactor:1,mobile:false});
  await until(async () => (await card(0)).right < (await card(1)).left,'desktop keeps both independent cards side by side');
  assert((await card(0)).bottom <= (await bounds(turnSelector(0))).top);
  console.log('Passed independent rotation, concurrent gestures, parking, space reclaimed after release, next pair, and fixed phone/desktop layouts.');
} finally {
  connection?.close();
  await closeBrowser(browser,profile);
}
