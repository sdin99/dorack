# PowerShell 7. Use a fresh, uniquely named internal project per lane.
[CmdletBinding()]
param([ValidateSet('Check','Compare','Smoke','Full')][string]$Mode = 'Check',
      [ValidateSet(1,2,4)][int]$Parallel = 1,
      [ValidateSet('matrix','inventory','eight','all','patch')][string]$Case = 'matrix',
      [ValidateRange(0,1000)][int]$Rate = 0)
$ErrorActionPreference = 'Stop'
$contract = $Mode -in 'Check','Compare'
if ($contract -and ($Case -ne 'matrix' -or $Rate)) { throw 'Load options require Smoke or Full' }
$compose = Join-Path $PSScriptRoot 'compose.yaml'
$envBefore = $env:LAB_PASSWORD
try {
    $env:LAB_PASSWORD = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $project = 'dorack-a1b-' + [guid]::NewGuid().ToString('N').Substring(0,12)
    $cores = docker info --format '{{.NCPU}}'
    if ($LASTEXITCODE -or [int]$cores -lt (3 * $Parallel)) { throw 'Each concurrent lane needs three logical CPUs' }
    $files = @('-f',$compose)
    if ($Mode -eq 'Compare') { $files += @('-f',(Join-Path $PSScriptRoot 'compare.yaml')) }
    docker compose -p $project @files build --quiet bench
    if ($LASTEXITCODE) { throw 'Image build failed' }
    $cases = if ($contract) { 0 } else { 0..3 }
    $passed = $cases | ForEach-Object -Parallel {
        $ErrorActionPreference = 'Stop'
        $lane = $_
        $size = if ($lane -lt 2) { 100 } else { 1000 }
        $cap = if ($lane % 2) { 8 } else { 1 }
        $first = ($lane % $using:Parallel) * 3
        $argsCompose = @('-p', "$using:project-$lane") + $using:files
        $command = ($using:Mode).ToLowerInvariant()
        # Compose interpolation uses a separate process per lane.
        $start = [System.Diagnostics.ProcessStartInfo]::new('docker')
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.Environment['LAB_API_CPUS'] = "$first,$($first + 1)"
        $start.Environment['LAB_DB_CPU'] = "$($first + 2)"
        try {
            foreach ($arg in (@('compose') + $argsCompose + @('run','--rm','-T','bench',$command,"$size","$cap",$using:Case,"$using:Rate"))) {
                $start.ArgumentList.Add($arg)
            }
            $process = [System.Diagnostics.Process]::Start($start)
            $process.WaitForExit()
            if ($process.ExitCode) { throw "Failed lane $lane" }
        } finally {
            $start.ArgumentList.Clear()
            foreach ($arg in (@('compose') + $argsCompose + @('down','--volumes'))) {
                $start.ArgumentList.Add($arg)
            }
            $cleanup = [System.Diagnostics.Process]::Start($start)
            $cleanup.WaitForExit()
            if ($cleanup.ExitCode) { throw "Cleanup failed for lane $lane" }
        }
        $lane
    } -ThrottleLimit $Parallel
    if (@($passed).Count -ne @($cases).Count) { throw 'One or more lab lanes failed' }
} finally {
    $env:LAB_PASSWORD = $envBefore
}
