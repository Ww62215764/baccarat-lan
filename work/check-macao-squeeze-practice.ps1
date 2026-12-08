$ErrorActionPreference = 'Stop'
$visualRoot = if ($env:BACCARAT_VISUALS) { $env:BACCARAT_VISUALS } else { Join-Path $env:USERPROFILE '.codex/visualizations/2026/12/06/01a24ce9-bbb1-74a0-8c6a-b8f62ec932b5' }
$fragment = Join-Path $visualRoot 'macao-baccarat-squeeze-practice.html'
$target = Join-Path $PSScriptRoot 'macao-squeeze-practice-check.html'
$stdout = Join-Path $PSScriptRoot 'macao-squeeze-practice-output.txt'
$stderr = Join-Path $PSScriptRoot 'macao-squeeze-practice-errors.txt'
. (Join-Path $PSScriptRoot 'test-profile.ps1')
$profileDir = New-BaccaratTestProfile
try {
$clock = @'
<script>
(() => {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  const add = (callback,wait,interval) => {
    const id = ++nextId;
    timers.set(id,{callback,due:now + wait,interval});
    return id;
  };
  Object.defineProperty(performance,'now',{value:() => now});
  window.setTimeout = (callback,delay = 0) => add(callback,delay,0);
  window.setInterval = (callback,interval) => add(callback,interval,interval);
  window.clearTimeout = window.clearInterval = id => timers.delete(id);
  window.advanceClock = elapsed => {
    const target = now + elapsed;
    let iterations = 0;
    for (;;) {
      const next = [...timers.entries()].sort((first,second) => first[1].due - second[1].due)[0];
      if (!next || next[1].due > target) break;
      if (iterations++ > 10000) throw Error('scheduler loop');
      const [id,task] = next;
      now = task.due;
      if (task.interval) task.due += task.interval;
      else timers.delete(id);
      task.callback();
    }
    now = target;
  };
})();
</script>
'@
$tests = @'
<script>
(() => {
  const assert = (value,label) => { if (!value) throw Error(label); };
  const get = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const click = selector => get(selector).click();
  const text = selector => get(selector).textContent;
  const tick = window.advanceClock;
  const names = ['beads','big','eye','small','cockroach'];
  const labels = () => names.map(name => get('[data-road="' + name + '"] [role="img"]').ariaLabel);
  const resultCount = () => Number(text('[data-history-count]').match(/\d+/)[0]);
  const setDeckFront = window.setDeckFront;
  try {
    setDeckFront(['A\u2663','3\u2665','2\u2666','2\u2663','4\u2660','K\u2660','K\u2660','4\u2666','7\u2665','3\u2663']);
    assert(text('[data-seconds]') === '15' && get('[data-bet="P"]').disabled,'ready state');
    click('[data-practice]');
    assert(get('.practice-dialog').open && get('.practice-dialog [data-squeeze]'),'immediate practice from idle');
    tick(60000);
    assert(get('.practice-dialog [data-squeeze]') && !get('.practice-dialog [data-squeeze]').classList.contains('third'),'practice waits indefinitely');
    click('.practice-dialog [data-squeeze]');
    assert(get('.practice-dialog [data-squeeze].third'),'tap face-down card reveals second');
    const practiceCard = get('.practice-dialog [data-squeeze]');
    practiceCard.setPointerCapture = () => {};
    for (const [event,coordinate] of [['pointerdown',10],['pointermove',45],['pointerup',45]]) {
      practiceCard.dispatchEvent(new PointerEvent(event,{bubbles:true,pointerId:41,button:0,clientX:coordinate,clientY:10}));
    }
    assert(!get('.practice-dialog [data-squeeze]') && !get('[data-practice-reset]').hidden,'drag reveals third');
    click('[data-practice-reset]');
    assert(get('.practice-dialog [data-squeeze]'),'retry immediately');
    click('[data-practice-flip]');
    assert(get('.practice-dialog [data-squeeze].third'),'button reveals practice hand');
    click('.practice-dialog [data-close]');
    assert(resultCount() === 37 && text('[data-balance]') === '5,000','practice leaves actual shoe and balance intact');
    const before = labels();
    click('[data-deal]');
    click('[data-chip="100"]');
    click('[data-bet="P"]');
    tick(5650);
    assert(text('[data-seconds]') === '10' && text('[data-total]') === '100','countdown and placement');
    click('[data-deal]');
    tick(20000);
    assert(text('[data-seconds]') === '10' && resultCount() === 37 && get('[data-bet="P"]').disabled,'pause preserves time and stake');
    click('[data-deal]');
    tick(9349);
    assert(text('[data-seconds]') === '1' && !get('[data-bet="P"]').disabled,'last instant still open');
    tick(1);
    assert(text('[data-seconds]') === '0' && get('[data-bet="P"]').disabled,'automatically sealed at zero');
    click('[data-bet="B"]');
    assert(text('[data-total]') === '100','post-close stake rejected');
    tick(650);
    assert(all('[data-hand="P"] .back').length === 1 && all('[data-hand="B"] .playing').length === 0,'first card to player');
    tick(480);
    assert(all('[data-hand="B"] .back').length === 1,'second card to banker');
    tick(960);
    assert(all('.deal .playing.back').length === 4,'four face-down cards');
    tick(480);
    assert(all('[data-hand="P"] .playing:not(.back)').length === 2 && all('[data-hand="B"] .back').length === 2,'player flips first');
    tick(740);
    assert(all('.deal .playing.back').length === 0,'banker flips second');
    tick(740);
    assert(all('[data-hand="P"] .playing').length === 3,'player automatically draws third card');
    click('[data-deal]');
    tick(20000);
    assert(all('[data-hand="B"] .playing').length === 2 && resultCount() === 37,'pause during dealing');
    click('[data-deal]');
    tick(980);
    assert(all('[data-hand="B"] .playing').length === 3,'banker automatically draws third');
    click('[data-expand="eye"]');
    const displayedRoad = get('.expanded-road').innerHTML;
    tick(980);
    assert(resultCount() === 38 && text('[data-balance]') === '5,100','automatic settlement and win');
    assert(labels().every((label,index) => label !== before[index]),'all five roads update before next round');
    assert(get('.expanded-road').innerHTML !== displayedRoad,'open road view updates too');
    click('.road-dialog [data-close]');
    tick(4499);
    assert(text('[data-round]') === '38' && get('[data-bet="P"]').disabled,'settlement remains readable');
    tick(1);
    assert(text('[data-round]') === '39' && text('[data-seconds]') === '15' && !get('[data-bet="P"]').disabled,'next round opens automatically');
    assert(text('[data-total]') === '0','no repeat bet');
    const beforeTie = labels();
    tick(15000 + 650 + 4 * 480 + 2 * 740 + 2 * 980);
    assert(resultCount() === 39,'tie settles automatically');
    assert(labels().slice(0,2).every((label,index) => label !== beforeTie[index]),'tie recorded in two primary roads');
    assert(labels().slice(2).every((label,index) => label === beforeTie[index + 2]),'derived roads keep correct tie behavior');
    click('[data-deal]');
    click('[data-setup]');
    click('.shoe-form button[type="submit"]');
    tick(5 * 760);
    assert(text('[data-round]') === '1' && text('[data-seconds]') === '15' && resultCount() === 0,'opening steps advance automatically');
    setDeckFront(['A\u2663','3\u2665','2\u2666','2\u2663','4\u2660','K\u2660']);
    click('[data-chip="50"]');
    for (let index = 0; index < 3; index += 1) click('[data-bet="P"]');
    assert(get('[data-race="P"]').parentElement.dataset.yours === 'false','equal stake goes to earlier seat');
    click('[data-bet="P"]');
    assert(get('[data-race="P"]').parentElement.dataset.yours === 'true','higher stake wins');
    click('[data-undo]');
    assert(get('[data-race="P"]').parentElement.dataset.yours === 'false','undo restores opposite leader');
    click('[data-chip="500"]');
    click('[data-bet="P"]');
    click('[data-bet="B"]');
    assert(['P','B'].every(side => get('[data-race="' + side + '"]').parentElement.dataset.yours === 'true'),'two independent races');
    tick(15000 + 650 + 4 * 480);
    assert(text('[data-seconds]') === '12' && get('[data-hand="P"] [data-squeeze]'),'player second-card timer');
    assert(all('[data-hand="P"] .playing:not(.back)').length === 1 && text('[data-score="P"]') === '\u2013','conceal rank and score before reveal');
    assert(!get('.flip-row').hidden && !get('[data-flip]').disabled,'prominent live flip button');
    click('[data-flip]');
    assert(!get('.deal [data-squeeze]') && text('[data-score="P"]') === '3','tap reveals only gated hand');
    tick(740);
    assert(get('[data-hand="B"] [data-squeeze]'),'banker second-card turn');
    tick(11999);
    assert(get('[data-hand="B"] [data-squeeze]'),'still waiting before timeout');
    tick(1);
    assert(text('[data-score="B"]') === '5','timeout reveals card');
    tick(740);
    const dragCard = get('[data-hand="P"] [data-squeeze]');
    assert(dragCard.classList.contains('third'),'player third card is independently gated');
    dragCard.setPointerCapture = () => {};
    for (const [event,coordinate] of [['pointerdown',10],['pointermove',45],['pointerup',45]]) {
      dragCard.dispatchEvent(new PointerEvent(event,{bubbles:true,pointerId:42,button:0,clientX:coordinate,clientY:10}));
    }
    assert(text('[data-score="P"]') === '7','drag reveals third card');
    tick(980);
    assert(get('[data-hand="B"] [data-squeeze]').classList.contains('third'),'banker third card is independently gated');
    tick(12000 + 980);
    assert(resultCount() === 1,'after squeeze settle once and update history');
    assert(!get('.deal [data-squeeze]') && text('[data-balance]') === '5,250','payout and cleanup');
    assert(get('#jade-baccarat').scrollWidth <= get('#jade-baccarat').clientWidth,'layout fits');
    document.body.dataset.test = 'passed';
  } catch (error) {
    document.body.dataset.test = error.message;
  }
})();
</script>
'@
$app = Get-Content -LiteralPath $fragment -Raw -Encoding UTF8
$instrumented = $app.Replace('  if (globalThis.Tweak) {','  window.setDeckFront = cards => shoe.cards.splice(0,cards.length,...cards);' + [char]10 + '  if (globalThis.Tweak) {')
$head = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}</style>'
[IO.File]::WriteAllText($target,$head+$clock+$instrumented+$tests,[Text.UTF8Encoding]::new($false))
$browser = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
$common = @('--headless','--disable-gpu','--no-first-run','--disable-extensions',('--user-data-dir="{0}"' -f $profileDir))
$testArgs = $common + @('--window-size=1024,800','--dump-dom',([uri]::new($target).AbsoluteUri))
Start-Process -FilePath $browser -ArgumentList $testArgs -WindowStyle Hidden -Wait -RedirectStandardOutput $stdout -RedirectStandardError $stderr
$state = Get-Content -LiteralPath $stdout | Select-String -Pattern '<body data-test="[^"]+"'
if ($null -eq $state) { throw 'Browser did not report the verification result.' }
$state.Matches.Value
if ($state.Line -notmatch 'data-test="passed"') { throw 'Automatic dealing verification failed.' }
$countdownPreview = '<script>document.querySelector("[data-practice]").click();</script>'
[IO.File]::WriteAllText($target,$head+$clock+$app+$countdownPreview,[Text.UTF8Encoding]::new($false))
$screenshot = Join-Path $PSScriptRoot 'macao-squeeze-practice-desktop.png'
$shot = $common + @('--window-size=1024,690',('--screenshot="{0}"' -f $screenshot),([uri]::new($target).AbsoluteUri))
Start-Process -FilePath $browser -ArgumentList $shot -WindowStyle Hidden -Wait

} finally { Remove-BaccaratTestProfile $profileDir }
