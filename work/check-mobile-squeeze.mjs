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
const extraOnly = process.argv.includes('--extra');
const canvasOnly = process.argv.includes('--canvas');
const temp = join(profile,'mobile-squeeze-check.html');
const instrumented = app.replace('  atlas.decode().then', `
  window.auditSqueeze = () => {
    const {seen, pipSamples, width, height} = peel.renderer;
    return {
      seen: [...seen].map(i => [pipSamples[i][0].x / width, pipSamples[i][0].y / height]),
      goal: pipSamples.length, contacts: contacts.size, anchor: gesture?.anchor,
      curl: get('[data-squeeze]')?.dataset.curl, ready: peel.ready,
      faceLight: peel.renderer.faceLight,
      backend: peel.renderer.canvas.dataset.renderer,
      landscape: get('[data-squeeze]')?.dataset.landscape
    };
  };
  window.auditCourtArt = () => {
    const {face, pipSamples, width, height} = peel.renderer;
    const {data} = face.getContext('2d').getImageData(0,0,cardWidth,cardHeight);
    const hasInk = (x,y) => {
      const i = 4 * (Math.floor(y) * cardWidth + Math.floor(x));
      return data[i + 3] >= 230 && Math.min(data[i], data[i+1], data[i+2]) < 215;
    };
    const atMiddle = x => [125,129,133,137,141].every(y => hasInk(x,y));
    return {
      leftFrame: Array.from({length:18},(_,x) => x).find(atMiddle),
      rightFrame: Array.from({length:18},(_,x) => cardWidth - 1 - x).find(atMiddle),
      allSamplesInk: pipSamples.every(group => group.every(({x,y}) =>
        hasInk(x * cardWidth / width,y * cardHeight / height)))
    };
  };
  window.startNumberChecks = () => {
    cardIndex = cards.indexOf('4♦');
    restoreCard();
  };
  window.auditCorners = () => {
    const face = document.querySelector('.revealed-card');
    let texture = peel.renderer.face;
    if (face) {
      texture = document.createElement('canvas');
      texture.width = cardWidth;
      texture.height = cardHeight;
      texture.getContext('2d').drawImage(face, 0, 0);
    }
    const ctx = texture.getContext('2d');
    return artwork[cards[cardIndex]].indices.map(([left, top, right, bottom]) => {
      const {data} = ctx.getImageData(left, top, right - left, bottom - top);
      return data.some((value, index) => index % 4 !== 3 && value < 140);
    });
  };
  atlas.decode().then`);
await writeFile(temp,'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}</style>' + instrumented);
const browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',[
  '--headless','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-first-run','--disable-extensions',
  ...(canvasOnly ? ['--disable-webgl'] : []),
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
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
  await send('Page.navigate',{url:pathToFileURL(temp).href});
  await until(async () => await evaluate('!!document.querySelector("[data-squeeze]")'),'ready');
  const state = () => evaluate('auditSqueeze()');
  const bounds = () => evaluate('document.querySelector("[data-squeeze]").getBoundingClientRect().toJSON()');
  const click = data => evaluate('document.querySelector("[data-' + data + ']").click()');
  const contact = (id,x,y) => ({id,x,y});
  const touch = async (type,...touchPoints) => {
    await send('Input.dispatchTouchEvent',{type,touchPoints});
    await sleep(30);
  };
  const capture = async file => {
    const {data} = await send('Page.captureScreenshot',{format:'png'});
    await writeFile(join(work,canvasOnly ? 'canvas-' + file : file),Buffer.from(data,'base64'));
  };
  const cases = [
    ['方塊4', 2, 0],
    ['方塊5', 2, 1],
    ['黑桃6', 3, 0],
    ['黑桃7', 3, 1],
    ['黑桃8', 3, 2],
    ['紅桃9', 4, 1],
    ['紅桃10', 4, 2]
  ];
  const hiddenFace = () => evaluate('!document.querySelector("img.revealed-card")');
  const corners = () => evaluate('auditCorners()');
  const waitFlat = () => until(async () => (await state()).curl === 'flat','card springs flat');
  const centerCount = result => result.seen.filter(([x]) => Math.abs(x - .5) < .07).length;
  const steps = [.16,.22,.28,.34,.40,.46,.52,.58,.64,.70,.77];

  async function drag(path, fractions, stop = () => false, pin = false, screenshot) {
    const [x,y,dx,dy] = path;
    const anchor = pin ? [contact(1,x + dx * .93,y + dy * .93)] : [];
    if (pin) await touch('touchStart',...anchor);
    await touch('touchStart',...anchor,contact(3,x,y));
    let result;
    for (const fraction of fractions) {
      await touch('touchMove',...anchor,contact(3,x + dx * fraction,y + dy * fraction));
      result = await state();
      if (result.ready || stop(result)) break;
    }
    if (screenshot) await capture(screenshot);
    if (pin) {
      assert(!result.ready, 'the pinned card remains held');
      await touch('touchMove',...anchor,contact(3,x + dx * .45,y + dy * .45));
    }
    await touch('touchEnd');
    if (!result.ready) await waitFlat();
    return result;
  }

  async function rotateCard(upright, name) {
    await click('turn');
    await until(async () => {
      const rect = await evaluate('document.querySelector(".peel-surface").getBoundingClientRect().toJSON()');
      return (await state()).landscape === 'true' &&
        Math.abs(rect.width - upright.height) < 1 && Math.abs(rect.height - upright.width) < 1;
    },name + ' rotates 90 degrees');
    return bounds();
  }

  async function finishReveal(name, paths) {
    let result;
    for (const path of paths) {
      result = await drag(path,[.18,.31,.52,.68,.87,1,1.15]);
      if (result.ready) break;
    }
    assert(result.ready && result.seen.length === result.goal,
      name + ' fully reveals after all pips or picture areas: ' + JSON.stringify(result));
    await until(async () => await evaluate('document.querySelector("img.revealed-card")?.complete === true'),name + ' face image loads');
    assert.equal(await evaluate('document.querySelector("img.revealed-card").alt'), name);
    assert.deepEqual(await corners(),[true,true],name + ' both corner indices printed on the final face');
    assert.equal(await evaluate('window.scrollY'),0);
  }

  const inboardGrip = ([x,y,dx,dy]) => [x + dx * .14, y, dx * .85, dy];
  const deepSteps = [.32,.48,.64,.80,.96,1.04,1.12];

  async function checkExtraCards() {
    for (const [rank, name, pipCount] of [
      ['A','方塊A',1], ['2','方塊2',2], ['3','方塊3',3],
      ['J','梅花J',null], ['Q','梅花Q',null], ['K','梅花K',null]
    ]) {
      const upright = await bounds();
      const court = pipCount === null;
      const midY = upright.top + upright.height / 2;
      const longRight = [upright.right - 7,midY,-upright.width,0];
      const longLeft = [upright.left + 7,midY,upright.width,0];
      assert.deepEqual(await corners(),[false,false],name + ' begins with blank corner regions');

      if (court) {
        assert.equal((await state()).backend,canvasOnly ? 'canvas2d' : 'webgl',name + ' uses the expected renderer');
        const ink = await evaluate('auditCourtArt()');
        assert(ink.leftFrame < 10 && ink.rightFrame > 169, name + ' frame extends outward ' + JSON.stringify(ink));
        assert(ink.allSamplesInk,name + ' no exposure sample falls on white paper');
        const edge = await drag(longRight,[.18,.28,.34],undefined,false,'squeeze-court-' + rank + '.png');
        assert.equal(edge.curl,'bent',name + ' is visibly bent at the long edge');
        assert(!edge.ready && await hiddenFace(),name + ' partial picture remains covered');
        const opposite = await drag(longLeft,[.30,.46]);
        assert(edge.faceLight < 0 && opposite.faceLight > 0,name + ' face remains lit from the same side of the screen');
      } else {
        assert.equal((await state()).goal,pipCount,name);
        for (const edge of [longRight,longLeft]) {
          const peek = await drag(edge,[.18,.25,.33,.40],undefined,false,
            edge === longRight ? 'squeeze-blank-' + rank + '.png' : undefined);
          assert.equal(peek.curl,'bent');
          assert.equal(peek.seen.length,0,name + ' blank along both long edges');
          assert(!peek.ready && await hiddenFace());
        }
      }

      const rotated = await rotateCard(upright,name);
      const middleY = rotated.top + rotated.height / 2;
      const middleX = rotated.left + rotated.width / 2;
      const topEnd = [rotated.right - 7,middleY,-rotated.width,0];
      const bottomEnd = [rotated.left + 7,middleY,rotated.width,0];
      if (court) {
        await drag(topEnd,[.18,.26,.32],undefined,false,'squeeze-court-end-' + rank + '.png');
        assert(await hiddenFace(),name + ' picture at the short end does not reveal the rank');
      } else {
        const shallowSteps = [.16,.22,.28,.34,.40,.46];
        const endSteps = pipCount === 1 ? shallowSteps : [...shallowSteps,.52,.58,.64,.70];
        const end = await drag(topEnd,endSteps,result => result.seen.length > 0,
          false,'squeeze-blank-end-' + rank + '.png');
        assert.equal(end.seen.length,pipCount === 1 ? 0 : 1,name + ' first short-edge cue');
        if (pipCount > 1) {
          assert(end.seen[0][1] < .25 && centerCount(end) === 1,name + ' first short-end pip lies on the center line');
          const other = await drag(bottomEnd,endSteps,result => result.seen.length > 1);
          assert.equal(other.seen.length,2,name + ' opposite short edge exposes its own end pip');
          assert(other.seen[1][1] > .75 && centerCount(other) === 2);
        }
        const deep = await drag(inboardGrip(topEnd),deepSteps,undefined,true);
        assert.equal(centerCount(deep),pipCount,name + ' deeper short-edge drag exposes the center pattern');
        assert.equal(deep.seen.some(([,y]) => Math.abs(y - .5) < .06),pipCount !== 2,name + ' middle pip');
        assert(await hiddenFace());
      }

      assert.deepEqual(await corners(),[false,false],name + ' has blank corners after squeezing');
      await finishReveal(name,[topEnd,bottomEnd,
        [middleX,rotated.top + 6,0,rotated.height],
        [middleX,rotated.bottom - 6,0,-rotated.height],
        inboardGrip(topEnd),inboardGrip(bottomEnd)]);
      if (court) await capture('squeeze-court-flat-' + rank + '.png');
      console.log(name + ': checked both peel directions and both corner indices.');
      await click('next');
    }
  }

  if (extraOnly) {
    await checkExtraCards();
    console.log('Passed all three blank-edge ranks and all three court ranks.');
  } else {
  await evaluate('startNumberChecks()');

  for (const [name, sideCount, middleCount] of cases) {
    const upright = await bounds();
    assert(upright.height > upright.width && upright.width >= 155);
    assert.equal((await state()).goal, sideCount * 2 + middleCount, name);
    assert.deepEqual(await corners(), [false,false], name + ' peeking texture has blank corners');
    assert(await hiddenFace(), name + ' begins face down');

    if (name === '黑桃7') {
      const pinned = contact(1,upright.left + 13,upright.top + upright.height * .5);
      const pulling = contact(2,upright.right - 13,upright.top + upright.height * .5);
      await touch('touchStart',pinned);
      await touch('touchStart',pinned,pulling);
      await touch('touchMove',pinned,contact(2,pulling.x - 45,pulling.y - 12));
      const anchored = await state();
      assert(anchored.contacts === 2 && anchored.anchor.x < 20 && anchored.curl === 'bent');
      await capture('mobile-squeeze-two-finger.png');
      await touch('touchMove',pinned,contact(2,pulling.x + 34,pulling.y));
      await waitFlat();
      await touch('touchMove',pinned,contact(2,pulling.x - 80,pulling.y - 12));
      await touch('touchEnd');
      await waitFlat();
      assert.equal((await state()).contacts, 0);
      await click('reset');
    }

    const fromLong = [upright.right - 7,upright.top + upright.height / 2,-upright.width,0];
    const long = await drag(fromLong,steps,result => result.seen.length >= sideCount);
    assert.equal(long.seen.length,sideCount,name + ' long edge');
    assert(long.seen.every(([x]) => x > .65),name + ' long edge contains only the lifted column');
    assert(!long.ready && await hiddenFace());

    const rotated = await rotateCard(upright,name);
    assert.deepEqual((await state()).seen,long.seen,name + ' retains the exposed column');

    const midY = rotated.top + rotated.height / 2;
    const firstEnd = [rotated.right - 7,midY,-rotated.width,0];
    const otherEnd = [rotated.left + 7,midY,rotated.width,0];
    const firstPair = await drag(firstEnd,steps,result => result.seen.length > sideCount);
    const newlySeen = firstPair.seen.slice(sideCount);
    assert.equal(newlySeen.length,1,name + ' short edge first adds the other pip in the end pair');
    assert(newlySeen[0][0] < .35 && newlySeen[0][1] < .24,name + ' shows the end pair before the middle');
    assert(!firstPair.ready && await hiddenFace());

    const fromFirstEnd = await drag(inboardGrip(firstEnd),deepSteps,undefined,true);
    const fromBothEnds = await drag(inboardGrip(otherEnd),deepSteps,undefined,true);
    assert.equal(centerCount(fromBothEnds),middleCount,
      name + ' centre pips from the two short ends ' + JSON.stringify(fromBothEnds.seen));
    if (name === '黑桃7') {
      assert.equal(centerCount(fromFirstEnd),1,name + ' single center pip sits at the first end');
    }
    if (name === '黑桃8' || name === '紅桃10') {
      assert.equal(centerCount(fromFirstEnd),1,name + ' each short end contributes one center pip');
    }
    assert(!fromBothEnds.ready && await hiddenFace(),name + ' does not reveal on a partial drag');
    assert.deepEqual(await corners(),[false,false],name + ' corners stay hidden after both directions');

    await finishReveal(name,[
      firstEnd,
      otherEnd,
      [rotated.left + rotated.width / 2,rotated.top + 5,0,rotated.height],
      [rotated.left + rotated.width / 2,rotated.bottom - 5,0,-rotated.height]
    ]);
    console.log(`${name}: long edge ${sideCount}; short ends ${centerCount(fromFirstEnd)} then ${middleCount - centerCount(fromFirstEnd)} centre pips; both indices withheld until full reveal.`);
    await click('next');
  }
  await click('reset');
  assert.equal((await state()).curl,'flat');
  console.log('Passed all seven ranks, rotation, two-finger grip, spring return, and final corner indices.');
  }
} finally {
  connection?.close();
  await closeBrowser(browser,profile);
}
