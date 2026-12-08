$ErrorActionPreference = 'Stop'
$visualRoot = if ($env:BACCARAT_VISUALS) { $env:BACCARAT_VISUALS } else { Join-Path $env:USERPROFILE '.codex/visualizations/2026/12/06/01a24ce9-bbb1-74a0-8c6a-b8f62ec932b5' }
$fragment = Join-Path $visualRoot 'baccarat-lobby.html'
$target = Join-Path $PSScriptRoot 'lobby-check.html'
. (Join-Path $PSScriptRoot 'test-profile.ps1')
$profileDir = New-BaccaratTestProfile
try {
$assertions = @'
<script>
  const assert = (value, message) => { if (!value) throw Error(message); };
  const match = selector => document.querySelector(selector);
  const count = () => document.querySelectorAll('.table-tile').length;
  try {
    assert(count() === 4, 'all tables');
    match('[data-filter="fast"]').click();
    assert(count() === 2 && match('[data-view="S01"]'), 'fast tables');
    match('[data-favorite="S01"]').click();
    match('[data-filter="favorites"]').click();
    assert(count() === 2, 'favorites');
    match('[data-favorite="A02"]').click();
    assert(count() === 1, 'remove favorite');
    match('[data-view="S01"]').click();
    assert(match('dialog').open, 'open details');
    assert(match('.detail-road [role="img"]').getAttribute('aria-label').startsWith('\u5927\u8def'), 'big road');
    assert(match('.detail-road .with-tie'), 'tie overlay');
    match('[data-road="beads"]').click();
    assert(match('.detail-road [role="img"]').getAttribute('aria-label').startsWith('\u73e0\u76d8\u8def'), 'bead road');
    match('.close').click();
    assert(!match('dialog').open, 'close details');
    match('[data-filter="all"]').click();
    document.body.style.margin = '0';
    for (const width of [320, 540, 736, 1024]) {
      const root = match('#baccarat-lobby');
      root.style.width = width + 'px';
      assert(root.scrollWidth <= width, 'overflow at ' + width);
    }
    document.body.setAttribute('data-test', 'passed');
  } catch (error) {
    document.body.setAttribute('data-test', error.message);
  }
</script>
'@
$markup = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' + (Get-Content -LiteralPath $fragment -Raw -Encoding UTF8) + $assertions
[IO.File]::WriteAllText($target, $markup, [Text.UTF8Encoding]::new($false))
$browser = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
$browserOutput = Join-Path $PSScriptRoot 'lobby-chrome-output.txt'
$browserErrors = Join-Path $PSScriptRoot 'lobby-chrome-errors.txt'
$browserArgs = @('--headless', '--disable-gpu', '--no-first-run', '--disable-extensions', ('--user-data-dir="{0}"' -f $profileDir), '--window-size=1024,800', '--dump-dom', ([uri]::new($target).AbsoluteUri))
Start-Process -FilePath $browser -ArgumentList $browserArgs -WindowStyle Hidden -Wait -RedirectStandardOutput $browserOutput -RedirectStandardError $browserErrors
$state = Get-Content -LiteralPath $browserOutput | Select-String -Pattern '<body data-test="[^"]+"'
if ($null -eq $state) { throw 'Browser did not report the verification result.' }
$state.Matches.Value
if ($state.Line -notmatch 'data-test="passed"') { throw 'Lobby verification failed.' }

} finally { Remove-BaccaratTestProfile $profileDir }
