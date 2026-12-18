[CmdletBinding()]
param([switch]$RegressionOnly, [switch]$WithRust, [switch]$RegistrationOnly, [switch]$ProofOnly)
if (@($RegressionOnly,$WithRust,$RegistrationOnly,$ProofOnly).Where({$_}).Count -gt 1) { throw 'Choose one suite' }
$ErrorActionPreference = 'Stop'
$before = $env:LAB_PASSWORD
$project = 'dorack-grants-' + [guid]::NewGuid().ToString('N').Substring(0,12)
$compose = @('-p', $project, '-f', (Join-Path $PSScriptRoot 'permissions.yaml'))
$transportArgs = @()
if ($WithRust -or $ProofOnly) {
    $compose += @('-f', (Join-Path $PSScriptRoot 'transport.yaml'))
    $transportArgs = @('--rust')
}
if ($ProofOnly) { $compose += @('-f', (Join-Path $PSScriptRoot 'proof.yaml')) }
try {
    $env:LAB_PASSWORD = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    docker compose @compose build tests
    if ($LASTEXITCODE) { throw 'Build failed' }
    if ($ProofOnly) {
        . (Join-Path $PSScriptRoot 'test-pki.ps1')
        $pki = New-McpTestIdentities
        @{ serverCa=$pki.serverCa; server=$pki.server; clientCa=$pki.clientCa; wrongName=$pki.wrongName } |
            ConvertTo-Json -Depth 4 -Compress |
            docker compose @compose run --rm -T tests proof
        if ($LASTEXITCODE) { throw 'Device proof tests failed' }
        return
    }
    $suite = if ($RegistrationOnly) { 'registration' } elseif ($RegressionOnly) { 'regression' } else { 'all' }
    docker compose @compose run --rm -T tests $suite
    if ($LASTEXITCODE) { throw 'Permission tests failed' }
    if (!$RegressionOnly -and !$RegistrationOnly) {
        . (Join-Path $PSScriptRoot 'test-pki.ps1')
        New-McpTestIdentities | ConvertTo-Json -Depth 4 -Compress |
            docker compose @compose run --rm -T --entrypoint node tests test-mcp-transport.mjs @transportArgs
        if ($LASTEXITCODE) { throw 'Transport tests failed' }
    }
} finally {
    try {
        docker compose @compose down --volumes
        if ($LASTEXITCODE) { throw 'Test project cleanup failed' }
    } finally {
        $env:LAB_PASSWORD = $before
    }
}
