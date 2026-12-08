$ErrorActionPreference = 'Stop'
$visualRoot = if ($env:BACCARAT_VISUALS) { $env:BACCARAT_VISUALS } else { Join-Path $env:USERPROFILE '.codex/visualizations/2026/12/06/01a24ce9-bbb1-74a0-8c6a-b8f62ec932b5' }
$fragment = Join-Path $visualRoot 'baccarat-table.html'
$target = Join-Path $PSScriptRoot 'table-check.html'
$browserOutput = Join-Path $PSScriptRoot 'table-chrome-output.txt'
$browserErrors = Join-Path $PSScriptRoot 'table-chrome-errors.txt'
. (Join-Path $PSScriptRoot 'test-profile.ps1')
$profileDir = New-BaccaratTestProfile
try {
$assertions = @'
<script>
(async () => {
  const wait = () => new Promise(resolve => setTimeout(resolve, 510));
  const assert = (value, label) => { if (!value) throw Error(label); };
  const get = selector => document.querySelector(selector);
  const click = selector => get(selector).click();
  const read = selector => get(selector).textContent;
  try {
    const initial = Number(read('[data-round]'));
    assert(Number.parseInt(read('[data-history-count]'),10) === initial - 1,'initial round matches history');
    assert(document.querySelectorAll('.playing').length === 4, 'previous hand');
    click('[data-chip="100"]');
    click('[data-bet="P"]');
    click('[data-bet="B"]');
    assert(read('[data-total]') === '200' && read('[data-balance]') === '4,800', 'bet and reserve');
    click('[data-undo]');
    assert(read('[data-total]') === '100' && read('[data-balance]') === '4,900', 'undo');
    click('[data-deal]');
    assert(get('[data-bet="P"]').disabled && document.querySelectorAll('.playing.back').length === 6, 'dealing state');
    await wait();
    assert(read('[data-score="P"]') === '7' && read('[data-score="B"]') === '5', 'player wins');
    assert(read('[data-balance]') === '5,100', 'player payout');
    assert(Number.parseInt(read('[data-history-count]'),10) === initial,'append to history');
    click('[data-road="beads"]');
    assert(document.querySelectorAll('.bead').length === initial, 'bead road');
    click('[data-deal]');
    assert(Number(read('[data-round]')) === initial + 1 && read('[data-total]') === '0', 'next round');
    click('[data-bet="B"]');
    click('[data-bet="T"]');
    click('[data-deal]');
    await wait();
    assert(read('[data-score="P"]') === '7' && read('[data-score="B"]') === '7', 'tie result');
    assert(read('[data-balance]') === '5,900', 'tie payout and banker push');
    click('[data-road="big"]');
    assert(get('.has-tie'), 'big-road tie overlay');
    click('[data-deal]');
    click('[data-bet="B"]');
    click('[data-deal]');
    await wait();
    assert(read('[data-score="B"]') === '3' && read('[data-score="P"]') === '2', 'banker stands against 8');
    assert(read('[data-balance]') === '5,995', 'banker payout');
    const root = get('#jade-baccarat');
    assert(root.scrollWidth <= root.clientWidth, 'overall horizontal overflow');
    document.body.dataset.test = 'passed';
  } catch(error) {
    document.body.dataset.test = error.message;
  }
})();
</script>
'@
$app = Get-Content -LiteralPath $fragment -Raw -Encoding UTF8
$html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}</style>' + $app + $assertions
[IO.File]::WriteAllText($target,$html,[Text.UTF8Encoding]::new($false))
$browser = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
$browserArgs = @('--headless','--disable-gpu','--no-first-run','--disable-extensions',('--user-data-dir="{0}"' -f $profileDir),'--window-size=1024,800','--virtual-time-budget=2500','--dump-dom',([uri]::new($target).AbsoluteUri))
Start-Process -FilePath $browser -ArgumentList $browserArgs -WindowStyle Hidden -Wait -RedirectStandardOutput $browserOutput -RedirectStandardError $browserErrors
$state = Get-Content -LiteralPath $browserOutput | Select-String -Pattern '<body data-test="[^"]+"'
if ($null -eq $state) { throw 'Browser did not report a verification result.' }
$state.Matches.Value
if ($state.Line -notmatch 'data-test="passed"') { throw 'Table verification failed.' }

} finally { Remove-BaccaratTestProfile $profileDir }
