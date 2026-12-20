# Isolated lab. Persisted test keys always require -Exercise.
[CmdletBinding()]
param([switch]$Recovery, [switch]$Integration, [switch]$Exercise, [switch]$CompletionRecovery,
    [switch]$StopOrdering, [switch]$ReadRecovery, [string[]]$Cases)
$ErrorActionPreference = 'Stop'
$trials = @('normal')
if (@($CompletionRecovery,$StopOrdering,$ReadRecovery).Where({$_}).Count -gt 1) { throw 'Choose one integration suite.' }
if ($CompletionRecovery -or $StopOrdering -or $ReadRecovery) {
    $Integration = $true
    if ($ReadRecovery) {
        $trials = @('resume','stop-session','stop-read','lost-read')
    } elseif ($StopOrdering) {
        $trials = @('stop-audit','stop-committed','stop-retry','stop-first')
    } else {
        $trials = @('normal','lost','rollback','live-lost','unknown','before-publish','after-publish',
            'stored','spent','retry-lost','expired','audit','restore','revoked','suspended')
    }
    if ($Cases) {
        foreach ($item in $Cases) {
            if ($item -cnotin $trials) { throw 'Unknown completion scenario.' }
        }
        $trials = $trials.Where({ $_ -cin $Cases })
    }
} elseif ($Cases) { throw 'Cases require -CompletionRecovery, -StopOrdering or -ReadRecovery.' }
if ($Integration -and $Recovery) { throw 'Choose one Windows suite.' }
if ($Exercise -and !$Recovery -and !$Integration) { throw 'Choose -Recovery or -Integration for platform tests.' }
$previous = $env:DORACK_PROFILE_LAB
$previousReceipt = $env:DORACK_RECEIPT_LAB
if (!$IsWindows) { throw 'The profile lab requires Windows.' }
$null = Get-Command cargo -CommandType Application -ErrorAction Stop
$tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$work = Join-Path $tempRoot ("dorack-profile-" + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
Push-Location -LiteralPath $work
try {
    # Cargo also compiles the default mock for integration tests. Preserve
    # its compile-time paths to the tool description and offline fixtures.
    foreach ($file in 'tool.json','fixtures.json','rust/Cargo.toml','rust/Cargo.lock','rust/src') {
        $parent = Split-Path -Parent (Join-Path $work $file)
        $null = [IO.Directory]::CreateDirectory($parent)
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $parent -Recurse
    }
    # Restrict a new disposable profile root before writing any fixtures.
    $profiles = Join-Path $work 'profiles'
    $null = New-Item -ItemType Directory -Path $profiles
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $security = [Security.AccessControl.DirectorySecurity]::new()
    $security.SetOwner($sid)
    $security.SetAccessRuleProtection($true,$false)
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    Set-Acl -LiteralPath $profiles -AclObject $security
    # Separate controls: one extra allowed principal and one directory junction.
    $extra = Join-Path $profiles 'extra-grant'
    $null = New-Item -ItemType Directory -Path $extra
    $acl = Get-Acl -LiteralPath $extra
    $systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($systemSid,'Read','Allow'))
    Set-Acl -LiteralPath $extra -AclObject $acl
    $null = New-Item -ItemType Junction -Path (Join-Path $profiles 'redirect') -Target $extra
    $env:DORACK_PROFILE_LAB = $profiles
    $build = @('--manifest-path',(Join-Path $work 'rust/Cargo.toml'),'--locked','--offline','--target-dir',(Join-Path $work 'target'),'-j','4','--quiet')
    if (!$Recovery -and !$Integration) {
        cargo test @build --features windows-profile --test windows-profile
        if ($LASTEXITCODE) { throw 'Windows profile checks failed' }
        return
    }
    $feature = if ($Integration) { 'windows-live' } else { 'windows-recovery' }
    $build += @('--features',$feature,'--bin','dorack-windows-key')
    cargo test @build
    if ($LASTEXITCODE) { throw 'Windows recovery checks failed' }
    if ($Integration) { $build += @('--bin','dorack-mock') }
    cargo build @build
    if ($LASTEXITCODE) { throw 'Windows recovery build failed' }
    $exe = Join-Path $work 'target/debug/dorack-windows-key.exe'
    & $exe --probe
    if ($LASTEXITCODE) { throw 'Platform probe failed' }
    if ($Integration) {
        & $exe --check-mcp
        if ($LASTEXITCODE) { throw 'Offline MCP protocol checks failed' }
    }
    if (!$Exercise) {
        if ($Integration) { & (Join-Path $PSScriptRoot 'permissions.ps1') -WindowsClient $exe }
        Write-Output 'Controls only. No persisted key created.'
        return
    }
    # Exclusive across runs. Never reuse a directory left by an interrupted lab.
    $receipt = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Dorack-Restart-Lab-3b2'
    if (Test-Path -LiteralPath $receipt) { throw 'Review the previous restart lab before proceeding.' }
    $null = New-Item -ItemType Directory -Path $receipt
    Set-Acl -LiteralPath $receipt -AclObject $security
    $env:DORACK_RECEIPT_LAB = $receipt
    if ($Integration) {
        foreach ($trial in $trials) {
            Write-Output "Windows case: $trial"
            & (Join-Path $PSScriptRoot 'permissions.ps1') -WindowsClient $exe -WindowsCase $trial -Exercise
            if ($LASTEXITCODE -or [IO.Directory]::GetFileSystemEntries($receipt).Length) {
                throw 'Completion lab stopped. Review the protected lab directory.'
            }
        }
    } else { & $exe --restart }
    if ($LASTEXITCODE) { throw 'Restart lab stopped. Review the protected lab directory before another run.' }
    # Non-recursive. An unresolved record must survive build cleanup.
    [IO.Directory]::Delete($receipt)
} finally {
    $env:DORACK_PROFILE_LAB = $previous
    $env:DORACK_RECEIPT_LAB = $previousReceipt
    Pop-Location
    $actual = (Resolve-Path -LiteralPath $work).Path
    if ($actual -ne $work -or (Split-Path -Parent $actual) -ne $tempRoot.TrimEnd('\') -or
        (Split-Path -Leaf $actual) -notmatch '^dorack-profile-[0-9a-f]{32}$' -or
        ((Get-Item -LiteralPath $actual).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected build directory'
    }
    $link = Join-Path $work 'profiles\redirect'
    if (Test-Path -LiteralPath $link) {
        $item = Get-Item -LiteralPath $link -Force
        if ($item.LinkType -ne 'Junction' -or $item.Target -ne (Join-Path $work 'profiles\extra-grant')) {
            throw 'Unexpected test junction'
        }
        [IO.Directory]::Delete($item.FullName)
    }
    Remove-Item -LiteralPath $actual -Recurse -Force
}
