  export function layoutRoad(results) {
    const occupied = new Map();
    let previous;
    let streakColumn = 0;
    let turned = false;
    let leadingTies = 0;
    let leadingBankerPair = false;
    let leadingPlayerPair = false;
    for (const {result,bankerPair,playerPair} of results) {
      if (result === 'T') {
        if (previous) {
          previous.ties += 1;
          previous.bankerPair ||= bankerPair;
          previous.playerPair ||= playerPair;
        } else {
          leadingTies += 1;
          leadingBankerPair ||= bankerPair;
          leadingPlayerPair ||= playerPair;
        }
        continue;
      }
      let row = 0;
      let column = streakColumn;
      if (previous?.result === result) {
        row = previous.row;
        column = previous.column;
        if (!turned && row < 5 && !occupied.has((row + 1) + ',' + column)) row += 1;
        else {
          turned = true;
          do { column += 1; } while (occupied.has(row + ',' + column));
        }
      } else if (previous) {
        do { streakColumn += 1; } while (occupied.has('0,' + streakColumn));
        column = streakColumn;
        turned = false;
      }
      previous = {
        row,column,result,ties:leadingTies,
        bankerPair:bankerPair || leadingBankerPair,
        playerPair:playerPair || leadingPlayerPair
      };
      leadingTies = 0;
      leadingBankerPair = false;
      leadingPlayerPair = false;
      occupied.set(row + ',' + column, previous);
    }
    if (leadingTies) occupied.set('0,0',{row:0,column:0,result:'T',ties:leadingTies,bankerPair:leadingBankerPair,playerPair:leadingPlayerPair});
    return [...occupied.values()];
  }

  export function makeStreaks(results) {
    const streaks = [];
    for (const {result} of results) {
      if (result === 'T') continue;
      const last = streaks.at(-1);
      if (last?.result === result) last.length += 1;
      else streaks.push({result,length:1});
    }
    return streaks;
  }

  export function deriveRoad(streaks,distance) {
    const colors = [];
    for (const [column,streak] of streaks.entries()) {
      if (column < distance) continue;
      if (column > distance) {
        const equalLength = streaks[column - 1].length === streaks[column - distance - 1].length;
        colors.push({result:equalLength ? 'R' : 'U'});
      }
      const comparisonDepth = streaks[column - distance].length;
      for (let depth = 2; depth <= streak.length; depth += 1) {
        // Only the first entry past the comparison streak changes occupancy.
        colors.push({result:depth === comparisonDepth + 1 ? 'U' : 'R'});
      }
    }
    return colors;
  }


export function roadViewport(entries, columns) {
  const farthest = Math.max(0,...entries.map(entry => entry.column));
  const newest = entries.at(-1)?.column ?? 0;
  return Math.max(0,Math.min(newest,farthest - columns + 1));
}
