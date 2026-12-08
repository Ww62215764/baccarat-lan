import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('baccarat-lan/table.js',import.meta.url),'utf8');
function storage() {
  const entries = new Map();
  return {get length(){return entries.size},key:i=>[...entries.keys()][i],
    getItem:key=>entries.get(key)??null,setItem:(key,v)=>entries.set(key,v),removeItem:key=>entries.delete(key)};
}
const ctx=vm.createContext({sessionStorage:storage(),localStorage:storage(),state:{}});
vm.runInContext(code.slice(code.indexOf('function noteScope('),code.indexOf('function saveDrafts(')),ctx);
const first={session:'A',round:5,walletScope:'one',phase:'banker'},otherRoom={...first,session:'B'},otherPlayer={...first,walletScope:'two'};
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
const later={...first,round:6},supplement={...later,phase:'bankerThird'};
save(later,0);
ctx.state=supplement;
ctx.writeRoundNote('peel',{phase:supplement.phase,shown:[],cards:[{rotation:90,seen:[1,2]}]});
save(first,1); // A suspended tab saves stale data as it returns to the foreground.
assert.deepEqual(Array.from(ctx.readRoundNote('peel',later).shown),[0]);
assert.equal(ctx.readRoundNote('peel',supplement).cards[0].rotation,90);
const old={...first,round:9};
ctx.localStorage.setItem('baccarat.peel.A.one',JSON.stringify({session:'A',round:9,value:{phase:'banker',shown:[1]}}));
assert.deepEqual(Array.from(ctx.readRoundNote('peel',old).shown),[1]);
assert.equal(ctx.readRoundNote('peel',{...old,phase:'bankerThird'}),undefined);
const persistent=ctx.localStorage.setItem;
ctx.localStorage.setItem=()=>{throw Error('storage full')};
save(old,0);
assert.deepEqual(Array.from(ctx.readRoundNote('peel',old).shown).sort(),[0,1]);
ctx.localStorage.setItem=persistent;
console.log('PASS account, room, round and phase isolation, suspended tabs and legacy peel progress.');
