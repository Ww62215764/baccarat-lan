import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('baccarat-lan/table.js',import.meta.url),'utf8');
function storage() {
  const entries = new Map();
  return {getItem:key=>entries.get(key)??null,setItem:(key,v)=>entries.set(key,v),removeItem:key=>entries.delete(key)};
}
const ctx=vm.createContext({sessionStorage:storage(),localStorage:storage(),state:{}});
vm.runInContext(code.slice(code.indexOf('function noteScope('),code.indexOf('function saveDrafts(')),ctx);
const first={session:'A',round:5,walletScope:'one'},otherRoom={...first,session:'B'},otherPlayer={...first,walletScope:'two'};
function save(at,id) {
  ctx.state=at;
  ctx.writeRoundNote('draft',id);
  ctx.writeRoundNote('peel',{phase:'banker',shown:[id]});
}
save(first,1);save(otherRoom,2);save(otherPlayer,3);
for(const [who,id] of [[first,1],[otherRoom,2],[otherPlayer,3]]) {
  assert.equal(ctx.readRoundNote('draft',who),id);
  assert.deepEqual(Array.from(ctx.readRoundNote('peel',who).shown),[id]);
  assert.equal(ctx.readRoundNote('peel',{...who,round:6}),undefined);
}
console.log('PASS per-account/per-room draft and peel notes, A/B/A and next-round invalidation.');
