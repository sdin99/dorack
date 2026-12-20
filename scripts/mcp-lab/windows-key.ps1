# PowerShell 7. No user input is accepted for key names, profiles or endpoints.
[CmdletBinding()]
param([switch]$Exercise)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'The platform key lab requires Windows.' }
$null = Get-Command cargo -CommandType Application -ErrorAction Stop
$tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$work = Join-Path $tempRoot ("dorack-platform-" + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
Push-Location -LiteralPath $work
try {
    foreach ($file in 'Cargo.toml','Cargo.lock','src') {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot "rust/$file") -Destination $work -Recurse
    }
    $envArgs = @('--locked','--offline','--features','windows-key','--bin','dorack-windows-key','--target-dir',(Join-Path $work 'target'),'-j','4','--quiet')
    cargo test @envArgs
    if ($LASTEXITCODE) { throw 'Offline controls failed' }
    cargo build @envArgs
    if ($LASTEXITCODE) { throw 'Windows lab build failed' }

    $exe = Join-Path $work 'target/debug/dorack-windows-key.exe'
    & $exe --probe
    if ($LASTEXITCODE) { throw 'Platform provider unavailable. No alternate provider selected.' }
    if (!$Exercise) {
        Write-Output 'Probe only. No persisted key created.'
        return
    }
    & $exe --exercise
    if ($LASTEXITCODE) { throw 'Windows platform test failed' }
    & $exe --cleanup-check
    if ($LASTEXITCODE) { throw 'Failure cleanup check failed' }
} finally {
    Pop-Location
    $actual = (Resolve-Path -LiteralPath $work).Path
    if ($actual -ne $work -or (Split-Path -Parent $actual) -ne $tempRoot.TrimEnd('\') -or
        (Split-Path -Leaf $actual) -notmatch '^dorack-platform-[0-9a-f]{32}$' -or
        ((Get-Item -LiteralPath $actual).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected build directory'
    }
    Remove-Item -LiteralPath $actual -Recurse -Force
}
