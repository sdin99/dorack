# Offline lab only. No persisted CNG keys or registration services.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$previous = $env:DORACK_PROFILE_LAB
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
    cargo test --manifest-path (Join-Path $work 'rust/Cargo.toml') --locked --offline --features windows-profile --test windows-profile --target-dir (Join-Path $work 'target') -j 4 --quiet
    if ($LASTEXITCODE) { throw 'Windows recovery checks failed' }
} finally {
    $env:DORACK_PROFILE_LAB = $previous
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
