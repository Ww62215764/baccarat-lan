$ErrorActionPreference = 'Stop'
$visualRoot = if ($env:BACCARAT_VISUALS) { $env:BACCARAT_VISUALS } else { Join-Path $env:USERPROFILE '.codex/visualizations/2026/12/06/01a24ce9-bbb1-74a0-8c6a-b8f62ec932b5' }
$fragment = Join-Path $visualRoot 'macao-baccarat-dealing.html'
$target = Join-Path $PSScriptRoot 'macao-dealing-check.html'
$stdout = Join-Path $PSScriptRoot 'macao-dealing-output.txt'
$stderr = Join-Path $PSScriptRoot 'macao-dealing-errors.txt'
. (Join-Path $PSScriptRoot 'test-profile.ps1')
$profileDir = New-BaccaratTestProfile
try {
$assertions = @'
<script>
(() => {
  const assert = (value,label) => { if (!value) throw Error(label); };
  const get = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const click = selector => get(selector).click();
  const text = selector => get(selector).textContent;
  const machineField = get('select[name="mode"]');
  const select = (selector,value) => {
    const field = get(selector);
    field.value = value;
    field.dispatchEvent(new Event('change',{bubbles:true}));
  };
  try {
    const {dealSteps, bankerDraws, newShoe, takeCard, setEnding} = window.dealingCheck;
    const allow = ['0123456789','0123456789','0123456789','012345679','234567','4567','67','','',''];
    for (let b = 0; b <= 9; b += 1) {
      assert(bankerDraws(b,undefined) === (b <= 5),'banker draws after standing player ' + b);
      for (let p = 0; p <= 9; p += 1) assert(bankerDraws(b,p) === allow[b].includes(String(p)),'table ' + b + '/' + p);
    }
    const sequences = [
      {cards:['K\u2660','3\u2663','8\u2666','5\u2665'],hands:[2,2],used:4},
      {cards:['K\u2660','3\u2663','6\u2666','2\u2665','A\u2660'],hands:[2,3],used:5},
      {cards:['A\u2660','A\u2663','2\u2666','2\u2665','8\u2660'],hands:[3,2],used:5},
      {cards:['K\u2660','K\u2663','Q\u2666','Q\u2665','J\u2660','J\u2663'],hands:[3,3],used:6}
    ];
    for (const {cards,hands,used} of sequences) {
      let count = 0;
      const deal = dealSteps(() => cards[count++],false);
      let step = deal.next();
      const frames = [];
      while (!step.done) { frames.push(step.value); step = deal.next(); }
      assert(frames.slice(0,4).map(x => x.player.length + ':' + x.banker.length).join() === '1:0,1:1,2:1,2:2','deal order');
      assert(frames[4].revealPlayer && !frames[4].revealBanker && frames[5].revealBanker,'player reveals first');
      assert(step.value.player.length === hands[0] && step.value.banker.length === hands[1] && count === used,'draw count');
    }
    assert(newShoe().cards.length === 408,'8 decks and eight burns');
    assert(newShoe({burn:'fixed',fixed:3}).cards.length === 413,'fixed burns');
    assert(newShoe({mode:'machine'}).cards.length === 416,'machine no burns');
    assert(newShoe({burn:'face'}).burnCount >= 1,'face card quantity');
    assert(all('.road-grid').length === 5 && text('[data-round]') === '38','initial road board');
    click('[data-rules]');
    assert(get('.rules-dialog').open,'rules');
    click('.rules-dialog [data-close]');
    click('[data-bet="P"]');
    assert(get('[data-setup]').disabled,'preserve live bets');
    click('[data-deal]');
    assert(all('[data-hand="P"] .back').length === 1 && all('[data-hand="B"] .playing').length === 0,'first physical card');
    assert(get('[data-bet="P"]').disabled,'sealed betting');
    click('[data-deal]');
    assert(all('[data-hand="B"] .back').length === 1,'second card banker');
    let guard = 0;
    while (get('[data-deal]').textContent.includes('\u6B65') && guard++ < 10) click('[data-deal]');
    assert(text('[data-history-count]').includes('38'),'road after settlement');
    click('[data-setup]');
    select('select[name="burn"]','fixed');
    select('select[name="fixed"]','3');
    get('input[name="each"]').checked = true;
    click('.shoe-form button[type="submit"]');
    assert(get('[data-bet="P"]').disabled,'no betting before burn');
    for (let openingStep = 1; openingStep < 5; openingStep += 1) click('[data-deal]');
    assert(text('[data-round]') === '1' && text('[data-shoe]') === '13' && text('[data-result]').includes('3'),'new shoe open');
    assert(text('[data-history-count]').includes('0'),'new road');
    click('[data-deal]');
    click('[data-deal]');
    assert(!get('.playing') && text('[data-result]').includes('\u92B7'),'optional hand burn');
    while (get('[data-deal]').textContent.includes('\u6B65')) click('[data-deal]');
    click('[data-setup]');
    select('select[name="mode"]','machine');
    assert(get('[data-manual]').hidden && machineField.value === 'machine','machine setup');
    click('.shoe-form button[type="submit"]');
    click('[data-deal]');
    click('[data-deal]');
    assert(get('[data-hand="P"] .playing:not(.back)'),'machine deals face up');
    while (get('[data-deal]').textContent.includes('\u6B65')) click('[data-deal]');
    assert(window.dealingCheck.shoeSize() === 416,'machine returns all cards');
    for (const end of ['current','next']) {
      const scenario = setEnding(end);
      takeCard();
      assert(scenario.finalRound === (end === 'next' ? 8 : 7),'cut card ending option');
    }
    document.body.dataset.test = 'passed';
  } catch (error) {
    document.body.dataset.test = error.message;
  }
})();
</script>
'@
$app = Get-Content -LiteralPath $fragment -Raw -Encoding UTF8
$injection = @'
  window.dealingCheck = {dealSteps,bankerDraws,newShoe,takeCard,shoeSize:() => shoe.cards.length,
    setEnding:end => {shoe = newShoe({end}); shoe.cards.length = markerReserve; round = 7; return shoe;}};
'@
$instrumented = $app.Replace('  if (globalThis.Tweak) {',$injection + [char]10 + '  if (globalThis.Tweak) {')
$head = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}</style>'
[IO.File]::WriteAllText($target,$head+$instrumented+$assertions,[Text.UTF8Encoding]::new($false))
$browser = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
$common = @('--headless','--disable-gpu','--no-first-run','--disable-extensions',('--user-data-dir="{0}"' -f $profileDir))
$testArgs = $common + @('--window-size=1024,800','--dump-dom',([uri]::new($target).AbsoluteUri))
Start-Process -FilePath $browser -ArgumentList $testArgs -WindowStyle Hidden -Wait -RedirectStandardOutput $stdout -RedirectStandardError $stderr
$state = Get-Content -LiteralPath $stdout | Select-String -Pattern '<body data-test="[^"]+"'
if ($null -eq $state) { throw 'Browser did not report the verification result.' }
$state.Matches.Value
if ($state.Line -notmatch 'data-test="passed"') { throw 'Dealing verification failed.' }
[IO.File]::WriteAllText($target,$head+$app,[Text.UTF8Encoding]::new($false))
$screenshot = Join-Path $PSScriptRoot 'macao-dealing-desktop.png'
$shot = $common + @('--window-size=1024,670',('--screenshot="{0}"' -f $screenshot),([uri]::new($target).AbsoluteUri))
Start-Process -FilePath $browser -ArgumentList $shot -WindowStyle Hidden -Wait

} finally { Remove-BaccaratTestProfile $profileDir }
