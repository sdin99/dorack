[CmdletBinding()]
param([switch]$RegressionOnly, [switch]$WithRust, [switch]$RegistrationOnly, [switch]$ProofOnly, [switch]$IssuerOnly, [switch]$RecoveryOnly, [switch]$PickupOnly, [switch]$CompletionOnly, [switch]$FirstReadOnly, [string]$WindowsClient, [switch]$Exercise, [string]$WindowsCase='normal', [switch]$RemoteOnly)
if ($Exercise -and !$WindowsClient) { throw 'Use windows-profile.ps1 -Integration -Exercise.' }
if ($WindowsClient) {
    if (!$IsWindows -or !$env:DORACK_PROFILE_LAB -or (Split-Path -Leaf $WindowsClient) -ne 'dorack-windows-key.exe') { throw 'Use windows-profile.ps1 -Integration.' }
    $FirstReadOnly = $true
}
if (@($RegressionOnly,$WithRust,$RegistrationOnly,$ProofOnly,$IssuerOnly,$RecoveryOnly,$PickupOnly,$CompletionOnly,$FirstReadOnly,$RemoteOnly).Where({$_}).Count -gt 1) { throw 'Choose one suite' }
if ($FirstReadOnly) { $CompletionOnly = $true }
if ($CompletionOnly) { $PickupOnly = $true }
if ($RecoveryOnly -or $PickupOnly) { $IssuerOnly = $true }
$ErrorActionPreference = 'Stop'
$before = $env:LAB_PASSWORD
$project = 'dorack-grants-' + [guid]::NewGuid().ToString('N').Substring(0,12)
$compose = @('-p', $project, '-f', (Join-Path $PSScriptRoot 'permissions.yaml'))
$transportArgs = @()
if ($WithRust -or $ProofOnly -or $IssuerOnly) {
    $compose += @('-f', (Join-Path $PSScriptRoot 'transport.yaml'))
    $transportArgs = @('--rust')
}
if ($ProofOnly -or $IssuerOnly) { $compose += @('-f', (Join-Path $PSScriptRoot 'proof.yaml')) }
if ($IssuerOnly) { $compose += @('-f', (Join-Path $PSScriptRoot 'issuer.yaml')) }
if ($RecoveryOnly) { $compose += @('-f', (Join-Path $PSScriptRoot 'recovery.yaml')) }
if ($PickupOnly) { $compose += @('-f', (Join-Path $PSScriptRoot 'pickup.yaml')) }
if ($CompletionOnly) { $compose += @('-f', (Join-Path $PSScriptRoot 'completion.yaml')) }
if ($FirstReadOnly) { $compose += @('-f', (Join-Path $PSScriptRoot 'first-read.yaml')) }
try {
    $env:LAB_PASSWORD = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $targets = @('tests')
    if ($IssuerOnly) { $targets += 'issuer' }
    docker compose @compose build @targets
    if ($LASTEXITCODE) { throw 'Build failed' }
    if ($ProofOnly -or $IssuerOnly) {
        $mode = 'proof'
        if ($IssuerOnly) {
            $mode = 'issuer'
            docker compose @compose up --no-build --wait issuer
            if ($LASTEXITCODE) { throw 'Issuer startup failed' }
        }
        . (Join-Path $PSScriptRoot 'test-pki.ps1')
        $pki = New-McpTestIdentities
        $inputs = @{ serverCa=$pki.serverCa; server=$pki.server; clientCa=$pki.clientCa; wrongName=$pki.wrongName }
        if ($IssuerOnly) { $inputs.tlsFixture = $pki.tlsFixture }
        if ($CompletionOnly) {
            foreach ($fixture in 'a','sameKey','expired','wrongPurpose','other') {
                $inputs[$fixture] = $pki[$fixture]
            }
        }
        if ($WindowsClient) {
            $action = if ($Exercise) { 'live' } else { 'probe' }
            $inputs | ConvertTo-Json -Depth 4 -Compress |
                node (Join-Path $PSScriptRoot 'windows-run.mjs') $WindowsClient $action $WindowsCase @compose
        } else {
            $inputs | ConvertTo-Json -Depth 4 -Compress |
                docker compose @compose run --rm -T tests $mode
        }
        if ($LASTEXITCODE) { throw "Device $mode tests failed" }
        if ($RecoveryOnly) {
            $closed = @(docker compose @compose ps --all --status exited --format '{{.ExitCode}}' issuer)
            if ($LASTEXITCODE -or $closed.Count -ne 1 -or $closed[0] -ne '0') {
                throw 'Recovery issuer did not exit cleanly'
            }
            $events = @(docker compose @compose logs --no-log-prefix issuer)
            if ($LASTEXITCODE -or $events.Count -ne 22 -or $events[0] -ne 'ok: issuer peer restrictions and isolated CA' -or
                $events[-1] -ne 'ok: recovery issuer closed' -or
                $events.Where({ $_ -eq 'event: signing device certificate' }).Count -ne 12 -or
                $events.Where({ $_ -eq 'ok: recorded device certificate' }).Count -ne 8) {
                throw 'Unexpected recovery signer output'
            }
            Write-Output 'ok: twelve signing calls, eight acknowledged writes, issuer exited without extra output'
            return
        }
        if ($IssuerOnly) {
            $events = @(docker compose @compose logs --no-log-prefix issuer)
            $count = if ($FirstReadOnly) { 14 } elseif ($CompletionOnly) { 18 } elseif ($PickupOnly) { 10 } else { 6 }
            if ($WindowsClient) { $count = [int]$Exercise.IsPresent }
            if ($LASTEXITCODE -or $events.Count -ne (1 + 2 * $count) -or $events[0] -ne 'ok: issuer peer restrictions and isolated CA' -or
                $events.Where({ $_ -eq 'event: signing device certificate' }).Count -ne $count -or
                $events.Where({ $_ -eq 'ok: recorded device certificate' }).Count -ne $count) {
                throw 'Unexpected signer output'
            }
            Write-Output "ok: $count device signing calls, $count stored results, no extra signer output"
            if ($FirstReadOnly) {
                $logs = @(docker compose @compose logs --no-log-prefix postgres)
                if ($LASTEXITCODE -or !$logs.Count -or
                    ($logs -match 'C3_PRIVATE_|dorack_mcp_|BEGIN (CERTIFICATE|.*PRIVATE KEY)|Bearer |password=|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}')) {
                    throw 'Database log boundary check failed'
                }
                Write-Output 'ok: isolated database log boundary'
            }
        }
        return
    }
    $suite = if ($RemoteOnly) { 'remote' } elseif ($RegistrationOnly) { 'registration' } elseif ($RegressionOnly) { 'regression' } else { 'all' }
    docker compose @compose run --rm -T tests $suite
    if ($LASTEXITCODE) { throw 'Permission tests failed' }
    if (!$RegressionOnly -and !$RegistrationOnly -and !$RemoteOnly) {
        . (Join-Path $PSScriptRoot 'test-pki.ps1')
        New-McpTestIdentities | ConvertTo-Json -Depth 4 -Compress |
            docker compose @compose run --rm -T --entrypoint node tests test-mcp-transport.mjs @transportArgs
        if ($LASTEXITCODE) { throw 'Transport tests failed' }
    }
} finally {
    try {
        docker compose @compose down --volumes --rmi local
        if ($LASTEXITCODE) { throw 'Test project cleanup failed' }
    } finally {
        $env:LAB_PASSWORD = $before
    }
}
