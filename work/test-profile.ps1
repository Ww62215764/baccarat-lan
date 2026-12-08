function New-BaccaratTestProfile {
    $id = 'baccarat-browser-' + [guid]::NewGuid().ToString('N')
    $path = Join-Path ([IO.Path]::GetTempPath()) $id
    [IO.Directory]::CreateDirectory($path).FullName
}
function Remove-BaccaratTestProfile([string] $path) {
    $item = Get-Item -LiteralPath $path -ErrorAction Stop
    $tempRoot = (Get-Item -LiteralPath ([IO.Path]::GetTempPath())).FullName.TrimEnd('\')
    if ($item.Parent.FullName -ne $tempRoot -or $item.Name -notmatch '^baccarat-browser-[0-9a-f]{32}$' -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected browser profile path'
    }
    Remove-Item -LiteralPath $item.FullName -Recurse -Force
}
