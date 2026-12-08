import assert from 'node:assert/strict';
import {layoutRoad,makeStreaks,deriveRoad,roadViewport} from './baccarat-lan/roads.js';

const records = sequence => [...sequence].map(result => ({result}));
const coords = entries => entries.map(({row,column}) => [row,column]);
const colors = (input, distance) => deriveRoad(makeStreaks(records(input)),distance).map(mark => mark.result).join('');

const opening = [{result:'T',bankerPair:true},{result:'T',playerPair:true}];
assert.deepEqual(layoutRoad(opening),[{row:0,column:0,result:'T',ties:2,bankerPair:true,playerPair:true}]);
const joined = layoutRoad([...opening,...records('BTTPBT')]);
assert.deepEqual(coords(joined),[[0,0],[0,1],[0,2]]);
assert.deepEqual(joined.map(cell => cell.ties),[4,0,1]);
assert(joined[0].bankerPair && joined[0].playerPair);
assert.deepEqual(coords(layoutRoad(records('BBBBBBBBPPPPPPP'))),[
  [0,0],[1,0],[2,0],[3,0],[4,0],[5,0],[5,1],[5,2],
  [0,1],[1,1],[2,1],[3,1],[4,1],[4,2],[4,3]
]);
const longTail = layoutRoad(records('B'.repeat(40) + 'P'));
assert.equal(longTail.at(-1).column,1);
assert.equal(roadViewport(longTail,25),1);
assert.equal(roadViewport(layoutRoad(records('BP'.repeat(22))),25),19);

assert.deepEqual([1,2,3].map(distance => colors('BPBPBP',distance)),['RRRR','RRR','RR']);
assert.deepEqual([1,2,3].map(distance => colors('BPPBPPBPP',distance)),['UUUUUUU','RRRRR','UUUU']);
assert.deepEqual([1,2,3].map(distance => colors('BBPBBBPPBPP',distance)),['UURURUUU','RUUUUUR','RRRR']);
assert.deepEqual([1,2,3].map(distance => colors('BPTPBTPTPBTTPP',distance)),
  [1,2,3].map(distance => colors('BPPBPPBPP',distance)));

let seed = 741;
for (let shoe = 0; shoe < 1000; shoe++) {
  const outcomes = Array.from({length:82},() => {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    return {result:seed % 13 < 6 ? 'B' : seed % 13 < 12 ? 'P' : 'T'};
  });
  const nonTies = outcomes.filter(record => record.result !== 'T').length;
  const road = layoutRoad(outcomes);
  assert.equal(road.length,Math.max(1,nonTies));
  assert.equal(road.reduce((sum,cell)=>sum+cell.ties,0),outcomes.length - nonTies);
  assert(road.every(cell => cell.row >= 0 && cell.row < 6));
  const streaks = makeStreaks(outcomes);
  for (const offset of [1,2,3]) {
    const derived = deriveRoad(streaks,offset);
    const display = layoutRoad(derived);
    assert.equal(display.length,derived.length);
    if (display.length) {
      const start = roadViewport(display,16);
      assert(display.at(-1).column >= start && display.at(-1).column < start + 16);
    }
  }
}
console.log('Passed opening ties, pair annotations, collision, little-road starts, and 1,000 seeded shoe road layouts.');
