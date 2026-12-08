import re
from pathlib import Path
from deck_assets import deck_art


work = Path(__file__).resolve().parent
out = work / 'baccarat-lan'
out.mkdir(exist_ok=True)
art = deck_art()

def read(name):
    return (work / name).read_text(encoding='utf8')


physics = read('mobile-squeeze-physics.js')
adapter = """
  const loaded = atlas.decode();
  let tableValues = [];
  let finishGroup;
  let onCardRevealed;
  let onProgress;
  function showRevealedCard(peel,index) {
    onCardRevealed?.(index,peel.card,peel.rotation);
  }
  onTurn = peel => {
    if (!peel.card || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const surface = peel.card.querySelector('.peel-surface');
    const previous = surface.getAnimations().find(animation => animation.id === 'squeeze-turn');
    const progress = previous?.effect.getComputedTiming().progress ?? 1;
    peel.turnFrom = (previous ? peel.turnFrom * (1 - progress) : 0) - 90;
    previous?.cancel();
    surface.animate([{transform:'rotate(' + peel.turnFrom + 'deg)'},{transform:'rotate(0deg)'}],
      {id:'squeeze-turn',duration:150,easing:'ease-out'});
  };
  function centerSingle(peel) {
    if (table.dataset.layout === 'single') return;
    const before = peel.holder.getBoundingClientRect();
    table.dataset.layout = 'single';
    fitCard(peel);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const after = peel.holder.getBoundingClientRect();
    const dx = before.x + before.width / 2 - after.x - after.width / 2;
    const dy = before.y + before.height / 2 - after.y - after.height / 2;
    peel.holder.animate([{transform:`translate(${dx}px,${dy}px)`},{transform:'translate(0,0)'}],
      {id:'card-center',duration:190,easing:'ease-out'});
  }
  window.tableCards = {
    ready: loaded,
    face: value => deckTexture(value).url,
    progress() {
      return peels.slice(0,tableValues.length).map(peel => ({
        rotation:peel.rotation, seen:peel.revealed ? [] : [...peel.renderer.seen]
      }));
    },
    suspend() {
      for (const {turn} of turnTaps.values()) skipTurnClick.add(turn);
      turnTaps.clear();
      for (const peel of peels) {
        if (!peel.card || peel.ready) continue;
        stopMotion(peel);
        for (const id of peel.contacts.keys()) {
          if (peel.card.hasPointerCapture(id)) peel.card.releasePointerCapture(id);
        }
        peel.contacts.clear();
        peel.gesture = peel.keyboard = null;
        delete peel.card.dataset.dragging;
        flattenCard(peel);
        setCardHint(peel,'');
      }
      updateControls();
    },
    start(values, complete, reveal, shown = [], progress = [], save) {
      tableValues = values;
      finishGroup = complete;
      onCardRevealed = reveal;
      onProgress = save;
      restorePair(values,new Set(shown));
      peels.forEach((peel,index) => {
        if (!peel.card) return;
        const note = progress[index];
        peel.rotation = [0,90,180,270].includes(note?.rotation) ? note.rotation : values.length === 1 ? 90 : 0;
        peel.holder.style.setProperty('--turn',peel.rotation + 'deg');
        if (Array.isArray(note?.seen)) {
          for (const id of note.seen) {
            if (Number.isInteger(id) && id >= 0 && id < peel.renderer.pipSamples.length) peel.renderer.seen.add(id);
          }
        }
      });
    }
  };
  root.addEventListener('pointerdown',event => {
    const peel = peelFor(event.target);
    if (!peel) return;
    peel.holder.getAnimations().forEach(animation => animation.pause());
    peel.card.querySelector('.peel-surface').getAnimations().forEach(animation => animation.cancel());
  }, true);
  function resumeFreeCard() {
    for (const peel of peels) {
      if (!peel.contacts.size) peel.holder.getAnimations().forEach(animation => {
        if (animation.playState === 'paused') animation.play();
      });
    }
  }
  root.addEventListener('pointerup',resumeFreeCard);
  root.addEventListener('pointercancel',resumeFreeCard);
  for (const event of ['pointerup','pointercancel','click','keyup']) {
    root.addEventListener(event,() => onProgress?.());
  }
  loaded.then(() => {
    resize.observe(table);
  }).catch(() => setStatus('牌面載入失敗'));
"""
shell = re.sub(r'<!-- practice-only -->.*?<!-- /practice-only -->', '', read('mobile-squeeze-shell.html'), flags=re.S)
prefix = """<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>桌內咪牌</title>
<style>html,body{overflow:hidden;overscroll-behavior:none;background:transparent;color-scheme:dark}body{margin:0}</style>
"""
appearance = """
<style>
#squeeze-lab .lab {height:100dvh;display:grid;grid-template-rows:minmax(0,1fr);max-width:none;border:0;border-radius:0;background:transparent}
#squeeze-lab .touch-pad {--card-width:clamp(32px,min(116px,calc((100cqw - 84px) / 3),calc((100dvh - 6px) / 1.5)),116px);background:transparent}
#squeeze-lab .touch-pad[data-layout="single"] {--card-width:clamp(34px,min(140px,calc((100cqw - 42px) / 1.5),calc((100dvh - 17px) / 1.5)),140px)}
#squeeze-lab .touch-pad::before {display:none}
#squeeze-lab .lab-controls {position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%)}
#squeeze-lab .touch-pad[data-layout="pair"] .card-stage {grid-template-columns:repeat(2,minmax(0,1fr))}
#squeeze-lab .card-stage {height:100%;padding:0 2px 2px;gap:3px}
#squeeze-lab .card-slot {position:relative;grid-template-columns:minmax(0,1fr) 36px;grid-template-rows:minmax(0,1fr);gap:2px;align-items:center}
#squeeze-lab .touch-pad[data-layout="pair"] .card-slot:first-child {grid-template-columns:36px minmax(0,1fr)}
#squeeze-lab .touch-pad[data-layout="pair"] .card-slot:first-child .card-holder {grid-column:2;grid-row:1}
#squeeze-lab .touch-pad[data-layout="pair"] .card-slot:first-child [data-turn] {grid-column:1;grid-row:1}
#squeeze-lab [data-turn] {width:36px;height:44px;padding:0;line-height:19px;font-size:21px;background:#142231d9;border-color:#dcbb82;border-radius:7px}
#squeeze-lab [data-turn] span {font-size:9px;line-height:10px}
#squeeze-lab .card-hint {position:absolute;bottom:0;grid-area:auto;line-height:13px;min-height:0;z-index:2;pointer-events:none;font-size:9px;padding-inline:4px;border-radius:5px;background:#17243c}
</style>
"""
start = """<script>(() => {
  const root = document.getElementById('squeeze-lab');
  const get = selector => root.querySelector(selector);
  const rank = card => card.slice(0,-1);
  const suitNames = {'♠':'黑桃','♥':'紅桃','♦':'方塊','♣':'梅花'};
"""
(out / 'squeeze.html').write_text(prefix + shell + appearance + start + art + read('mobile-squeeze-deck.js') +
                                  read('mobile-squeeze-render.js') + physics + adapter + '\n})();</script></html>',
                                  encoding='utf8')
