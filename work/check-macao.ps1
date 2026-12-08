$ErrorActionPreference = 'Stop'
$visualRoot = if ($env:BACCARAT_VISUALS) { $env:BACCARAT_VISUALS } else { Join-Path $env:USERPROFILE '.codex/visualizations/2026/12/06/01a24ce9-bbb1-74a0-8c6a-b8f62ec932b5' }
$fragment = Join-Path $visualRoot 'macao-baccarat.html'
$target = Join-Path $PSScriptRoot 'macao-check.html'
$mobileTarget = Join-Path $PSScriptRoot 'macao-mobile.html'
$browserOutput = Join-Path $PSScriptRoot 'macao-chrome-output.txt'
$browserErrors = Join-Path $PSScriptRoot 'macao-chrome-errors.txt'
. (Join-Path $PSScriptRoot 'test-profile.ps1')
$profileDir = New-BaccaratTestProfile
try {
$screenshot = Join-Path $PSScriptRoot 'macao-desktop.png'
$mobileScreenshot = Join-Path $PSScriptRoot 'macao-mobile.png'
$assertions = @'
<script>
(async () => {
  const wait = () => new Promise(resolve => setTimeout(resolve, 510));
  const assert = (value, label) => { if (!value) throw Error(label); };
  const get = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const click = selector => get(selector).click();
  const read = selector => get(selector).textContent;
  const rods = ['eye','small','cockroach'];
  const numberOfMarks = type => all('[data-road="' + type + '"] .road-pin').length;
  const roadResults = type => get('[data-road="' + type + '"] .road-grid').getAttribute('aria-label').split('\uFF0C')[1].split('\uFF1B');
  try {
    const {layoutRoad, makeStreaks, deriveRoad} = window.macaoCheck;
    const shoe = sequence => Array.from(sequence, result => ({result}));
    const colors = (sequence, distance) => deriveRoad(makeStreaks(shoe(sequence)),distance).map(entry => entry.result).join('');
    assert(colors('BPBBPBBBB',1) === 'RUUUURR','reference play-by-play first seven');
    assert([1,2,3].map(distance => colors('BPBPBP',distance)).join(' ') === 'RRRR RRR RR','three start points');
    assert([1,2,3].every(distance => colors('BBTPPTBBPTPPB',distance) === colors('BBPPBBPPPB',distance)), 'ties ignored on derived roads');
    assert(colors('BBBBBBBPPPPPPPPB',1) === 'RRRRRRUU','compare streaks past row six');
    const corners = layoutRoad(shoe('TTBBBBBBBTPPPPPP'));
    assert(corners[0].row === 0 && corners[0].column === 0 && corners[0].ties === 2,'opening ties');
    assert(corners[6].row === 5 && corners[6].column === 1 && corners[6].ties === 1,'dragon tail and tie overlay');
    assert(corners.at(-1).row === 4 && corners.at(-1).column === 2,'blocked streak bends early');
    const count = Number(read('[data-round]')) - 1;
    assert(all('.road-grid').length === 5 && numberOfMarks('beads') === count,'all five open together');
    assert(rods.every(type => numberOfMarks(type) > 0),'all derived roads populated');
    assert(all('[data-ask] .road-pin').length === 6,'both what-if sets');
    assert(get('[data-road="beads"] .pair-mark'),'pair marks');
    for (const type of ['beads','big',...rods]) {
      click('[data-expand="' + type + '"]');
      assert(get('dialog').open && !get('.expanded-road').hidden,'expand ' + type);
      assert(all('.expanded-road .road-pin').length === roadResults(type).length,'complete expanded ' + type);
      click('[data-close]');
    }
    click('[data-history-count]');
    assert(get('dialog').open && all('.shoe-list li').length === count,'full shoe dialog');
    click('[data-close]');
    assert(!get('dialog').open,'close shoe dialog');
    const before = rods.map(type => roadResults(type).length);
    const asks = all('[data-ask="P"] .road-pin').map(pin => pin.classList.contains('red'));
    click('[data-chip="100"]');
    click('[data-bet="P"]');
    click('[data-bet="B"]');
    click('[data-undo]');
    assert(read('[data-total]') === '100' && read('[data-balance]') === '4,900','stake and undo');
    click('[data-deal]');
    assert(get('[data-bet="P"]').disabled,'bets locked while dealing');
    await wait();
    assert(read('[data-balance]') === '5,100','player payout');
    assert(numberOfMarks('beads') === count + 1,'bead update');
    assert(rods.every((type,index) => roadResults(type).length === before[index] + 1),'all lower roads update');
    assert(rods.every((type,index) => (roadResults(type).at(-1) === '\u7D05') === asks[index]),'what-if markings match actual player win');
    click('[data-deal]');
    click('[data-bet="B"]');
    click('[data-bet="T"]');
    click('[data-deal]');
    await wait();
    assert(read('[data-balance]') === '5,900','tie payout and push');
    assert(numberOfMarks('beads') === count + 2 && rods.every((type,index) => roadResults(type).length === before[index] + 1),'ties update bead and not lower roads');
    click('[data-deal]');
    click('[data-bet="B"]');
    click('[data-deal]');
    await wait();
    assert(read('[data-balance]') === '5,995','banker payout');
    const root = get('#jade-baccarat');
    assert(root.scrollWidth <= root.clientWidth, 'horizontal layout');
    document.body.dataset.test = 'passed';
  } catch(error) {
    document.body.dataset.test = error.message;
  }
})();
</script>
'@
$prelude = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}</style>'
$app = Get-Content -LiteralPath $fragment -Raw -Encoding UTF8
$instrumented = $app.Replace('  renderBetting();' + [char]10 + '  if (globalThis.Tweak)', '  renderBetting();' + [char]10 + '  window.macaoCheck = {layoutRoad, makeStreaks, deriveRoad};' + [char]10 + '  if (globalThis.Tweak)')
[IO.File]::WriteAllText($target,$prelude + $instrumented + $assertions,[Text.UTF8Encoding]::new($false))
$browser = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
$commonArgs = @('--headless','--disable-gpu','--no-first-run','--disable-extensions',('--user-data-dir="{0}"' -f $profileDir))
$testArgs = $commonArgs + @('--window-size=1024,800','--virtual-time-budget=2500','--dump-dom',([uri]::new($target).AbsoluteUri))
Start-Process -FilePath $browser -ArgumentList $testArgs -WindowStyle Hidden -Wait -RedirectStandardOutput $browserOutput -RedirectStandardError $browserErrors
$state = Get-Content -LiteralPath $browserOutput | Select-String -Pattern '<body data-test="[^"]+"'
if ($null -eq $state) { throw 'Browser did not report the verification result.' }
$state.Matches.Value
if ($state.Line -notmatch 'data-test="passed"') { throw 'Table verification failed.' }

[IO.File]::WriteAllText($target,$prelude + $app,[Text.UTF8Encoding]::new($false))
$shotArgs = $commonArgs + @('--window-size=1024,610',('--screenshot="{0}"' -f $screenshot),([uri]::new($target).AbsoluteUri))
Start-Process -FilePath $browser -ArgumentList $shotArgs -WindowStyle Hidden -Wait
$mobileMarkup = $prelude + '<iframe title="320px preview" src="macao-check.html" style="display:block;width:320px;height:1050px;border:0"></iframe>'
[IO.File]::WriteAllText($mobileTarget,$mobileMarkup,[Text.UTF8Encoding]::new($false))
$mobileArgs = $commonArgs + @('--window-size=500,1080',('--screenshot="{0}"' -f $mobileScreenshot),([uri]::new($mobileTarget).AbsoluteUri))
Start-Process -FilePath $browser -ArgumentList $mobileArgs -WindowStyle Hidden -Wait

} finally { Remove-BaccaratTestProfile $profileDir }
