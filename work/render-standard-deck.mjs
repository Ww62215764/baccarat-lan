import { createProfile, closeBrowser } from './test-browser-profile.mjs';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

const work = join(process.cwd(),'work');
const profile = createProfile();
const source = await readFile(join(work,'english-pattern-deck.svg'),'utf8');
const file = join(work,'standard-deck-render.html');
await writeFile(file,'<!doctype html><meta charset="utf-8"><script id="source" type="application/octet-stream">' + Buffer.from(source).toString('base64') + '</script>');
const browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',[
  '--headless','--disable-gpu','--no-first-run','--disable-extensions','--remote-debugging-port=0','--user-data-dir=' + profile,
  pathToFileURL(file).href
],{windowsHide:true,stdio:'ignore'});
let socket;
try {
  let port;
  for (let attempt = 0; attempt < 40 && !port; attempt += 1) {
    try { port = (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]; }
    catch (error) { if (error.code !== 'ENOENT') throw error; await wait(150); }
  }
  assert(port,'browser debug port');
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(pages.find(item => item.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve,reject) => {
    socket.addEventListener('open',resolve,{once:true});
    socket.addEventListener('error',reject,{once:true});
  });
  let sequence = 0;
  const waiting = new Map();
  socket.addEventListener('message',event => {
    const {id,result,error} = JSON.parse(event.data);
    const task = waiting.get(id);
    if (!task) return;
    waiting.delete(id);
    if (error) task.reject(Error(error.message));
    else task.resolve(result);
  });
  const send = (method,params) => new Promise((resolve,reject) => {
    const id = ++sequence;
    waiting.set(id,{resolve,reject});
    socket.send(JSON.stringify({id,method,params}));
  });
  const evaluate = async expression => {
    const {result,exceptionDetails} = await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  for (let attempt = 0; attempt < 30 && !(await evaluate('!!document.querySelector("#source")')); attempt += 1) await wait(100);
  const result = await evaluate('(async () => {' +
    'const source = new TextDecoder().decode(Uint8Array.from(atob(document.querySelector("#source").textContent),x=>x.charCodeAt(0)));' +
    'const xml = new DOMParser().parseFromString(source,"image/svg+xml"); xml.querySelector("#rect4")?.remove();' +
    'const image = new Image(); image.src = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(xml.documentElement)],{type:"image/svg+xml"})); await image.decode();' +
    'const canvas = document.createElement("canvas"); canvas.width=13*180; canvas.height=4*270; const ctx=canvas.getContext("2d");' +
    'for(let row=0;row<4;row++)for(let col=0;col<13;col++){ctx.drawImage(image,30+col*390,30+row*570,360,540,col*180,row*270,180,270);}' +
    'return {webp:canvas.toDataURL("image/webp",.94),png:canvas.toDataURL("image/png")};})()');
  await writeFile(join(work,'standard-deck.webp'),Buffer.from(result.webp.split(',')[1],'base64'));
  await writeFile(join(work,'standard-deck.png'),Buffer.from(result.png.split(',')[1],'base64'));
  console.log('Rendered 52 source faces into the transparent deck atlas.');
} finally {
  socket?.close();
  await closeBrowser(browser,profile);
}
