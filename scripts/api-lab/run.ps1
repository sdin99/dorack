# PowerShell 7. Use a fresh, uniquely named internal project per lane.
[CmdletBinding()]
param([ValidateSet('Check','Compare','Package','Smoke','Full','Trial','Paired')][string]$Mode = 'Check',
      [ValidateSet(1,2,4,8,16)][int]$Parallel = 1,
      [ValidateSet('matrix','inventory','eight','all','patch')][string]$Case = 'matrix',
      [ValidateRange(0,1000)][int]$Rate = 0,
      [string]$ResultDir)
$ErrorActionPreference = 'Stop'
$paired = $Mode -in 'Paired','Trial'
if (!$paired -and ($Parallel -gt 4 -or $ResultDir)) { throw 'Extra lanes and output directory require Trial or Paired' }
if ($ResultDir) {
    if (Test-Path -LiteralPath $ResultDir) { throw 'Use a new result directory' }
    $ResultDir = (New-Item -ItemType Directory -Path $ResultDir).FullName
}
$contract = $Mode -in 'Check','Compare','Package'
if ($contract -and ($Case -ne 'matrix' -or $Rate)) { throw 'Load options require a measurement mode' }
$compose = Join-Path $PSScriptRoot 'compose.yaml'
$envBefore = $env:LAB_PASSWORD
$variantBefore = $env:LAB_VARIANT
try {
    $env:LAB_PASSWORD = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $project = 'dorack-a1b-' + [guid]::NewGuid().ToString('N').Substring(0,12)
    $cores = docker info --format '{{.NCPU}}'
    $width = if ($paired) { 1 } else { 3 }
    if ($LASTEXITCODE -or [int]$cores -lt ($width * $Parallel)) { throw 'Not enough logical CPUs for requested concurrency' }
    $files = @('-f',$compose)
    $buildFiles = $files
    if ($Mode -eq 'Compare' -or $paired) { $buildFiles += @('-f',(Join-Path $PSScriptRoot 'compare.yaml')) }
    if ($Mode -eq 'Package') { $buildFiles += @('-f',(Join-Path $PSScriptRoot 'package.yaml')) }
    # The build and every lane name the image to run by this variant.
    $env:LAB_VARIANT = if ($Mode -eq 'Package') { 'package' }
        elseif ($paired -or $Mode -eq 'Compare') { 'compare' } else { 'baseline' }
    docker compose -p $project @buildFiles build --quiet bench
    if ($LASTEXITCODE) { throw 'Image build failed' }
    # Only the images it was built from carry the project name. They are done.
    $bases = @(docker image ls --filter "reference=$project-*" --format '{{.Repository}}:{{.Tag}}')
    if ($bases) { docker image rm @bases | Out-Null }
    if ($LASTEXITCODE) { Write-Warning 'Image cleanup failed' }
    $cases = if ($contract) { 0 } elseif ($paired -and $Case -eq 'matrix') { 0..15 } else { 0..3 }
    $groups = [Math]::Ceiling(@($cases).Count / $Parallel)
    for ($batch=0; $batch -lt $groups; $batch++) {
        $work = @($cases | Select-Object -Skip ($batch * $Parallel) -First $Parallel)
        $passed = $work | ForEach-Object -Parallel {
            $ErrorActionPreference = 'Stop'
            $lane = $_
            $kind = $using:Case
            if ($using:paired -and $kind -eq 'matrix') {
                $kind = @('inventory','eight','all','patch')[[Math]::Floor($lane / 4)]
            }
            if ($using:paired) { Start-Sleep -Milliseconds (1100 * ($lane % $using:Parallel)) }
            $size = if (($lane % 4) -lt 2) { 100 } else { 1000 }
            $cap = if ($lane % 2) { 8 } else { 1 }
            $first = ($lane % $using:Parallel) * $using:width
            $argsCompose = @('-p', "$using:project-$lane") + $using:files
            $command = ($using:Mode).ToLowerInvariant()
            # Compose interpolation uses a separate process per lane.
            $start = [System.Diagnostics.ProcessStartInfo]::new('docker')
            $start.UseShellExecute = $false
            $start.CreateNoWindow = $true
            $start.Environment['LAB_API_CPUS'] = "$first,$($first + 1)"
            $start.Environment['LAB_DB_CPU'] = "$($first + 2)"
            if ($using:paired) {
                $start.Environment['LAB_API_CPUS'] = "$first"
                $start.Environment['LAB_DB_CPU'] = "$first"
                $start.RedirectStandardOutput = $true
            }
            try {
                foreach ($arg in (@('compose') + $argsCompose + @('run','--rm','-T','bench',$command,"$size","$cap",$kind,"$using:Rate"))) {
                    $start.ArgumentList.Add($arg)
                }
                $process = [System.Diagnostics.Process]::Start($start)
                if ($using:paired) {
                    $lines = 0
                    while ($null -ne ($line = $process.StandardOutput.ReadLine())) {
                        $row = ConvertFrom-Json -InputObject $line
                        if ($row.pair) { $lines++ }
                        if ($using:ResultDir) {
                            $path = Join-Path $using:ResultDir "$kind-$size-$cap.jsonl"
                            [IO.File]::AppendAllText($path, $line + [Environment]::NewLine)
                        }
                        Write-Information $line -InformationAction Continue
                    }
                    $expected = if ($command -eq 'paired') { 10 } else { 2 }
                    if ($lines -ne $expected) { throw "Incomplete measurements for lane $lane" }
                }
                $process.WaitForExit()
                if ($process.ExitCode) { throw "Failed lane $lane" }
            } catch {
                # Keep other isolated lanes running. The batch check still fails.
                Write-Warning "Failed $kind $size/$cap ($lane): $($_.Exception.Message)"
                return
            } finally {
                $start.RedirectStandardOutput = $false
                $start.ArgumentList.Clear()
                foreach ($arg in (@('compose') + $argsCompose + @('down','--volumes'))) {
                    $start.ArgumentList.Add($arg)
                }
                $cleanup = [System.Diagnostics.Process]::Start($start)
                $cleanup.WaitForExit()
                if ($cleanup.ExitCode) { Write-Warning "Cleanup failed for lane $lane" }
            }
            if (!$cleanup.ExitCode) { $lane }
        } -ThrottleLimit $Parallel
        if (@($passed).Count -ne $work.Count) { throw 'One or more lab lanes failed' }
    }
} finally {
    $env:LAB_PASSWORD = $envBefore
    $env:LAB_VARIANT = $variantBefore
}
