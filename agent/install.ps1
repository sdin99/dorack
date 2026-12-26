# Installs dorack-agent on Windows 10, Windows Server 2019 and later (x64).
# Dorack shows the whole command, with its own address and a code that works once:
#
#   & ([scriptblock]::Create((irm <this file>))) -Url https://dorack.example.com -Code XXXX-XXXX-XXXX
#
# Run it in PowerShell as administrator. Without -Url and -Code it updates an
# agent that is already connected. With -Uninstall it removes the agent.
# -Processes lists the programs that use this computer the most as well, and
# -Updates lets Dorack update the agent to newer official releases.
param([string]$Url, [string]$Code, [switch]$Processes, [switch]$Updates, [switch]$Uninstall)

# Filled in by the release build, so this file vouches for the program it gets.
$version = '@VERSION@'
$sha256 = '@SHA256_windows_amd64@'

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # Windows PowerShell downloads far slower with it
$from = "https://github.com/sdin99/dorack/releases/download/agent-v$version"
if ($env:DORACK_AGENT_FROM) { $from = $env:DORACK_AGENT_FROM }

# Not "exit" anywhere: this runs inside the window it was pasted into.
function Start-Agent([string]$program, [string[]]$options) {
  # Windows PowerShell can mistake what a program writes for an error of its own.
  $ErrorActionPreference = 'Continue'
  & $program @options
  if ($LASTEXITCODE -ne 0) { throw 'dorack-agent: stopped, see the message above' }
}

# Virus scanners like to hold on to a program for a moment after it ran.
function Remove-Folder([string]$path) {
  for ($try = 1; Test-Path -LiteralPath $path; $try++) {
    try { Remove-Item -LiteralPath $path -Recurse -Force }
    catch { if ($try -ge 10) { throw }; Start-Sleep -Milliseconds 500 }
  }
}

$user = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $user.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'dorack-agent: open PowerShell with "Run as administrator" and run the command there'
}
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw 'dorack-agent: this needs 64-bit PowerShell on an x64 processor' }
if ([Environment]::OSVersion.Version.Build -lt 17763) { throw 'dorack-agent: this needs Windows 10 version 1809, Windows Server 2019 or later' }

$folder = Join-Path $env:ProgramFiles 'dorack-agent'
if ($Uninstall) {
  $program = Join-Path $folder 'dorack-agent.exe'
  if (-not (Test-Path -LiteralPath $program)) { throw 'dorack-agent: no agent is installed here' }
  Start-Agent $program @('uninstall')
  Remove-Folder $folder
  return
}

# Where only administrators can write, so nobody can swap the file after the check.
$new = Join-Path $env:ProgramFiles ('dorack-agent.' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $new | Out-Null
try {
  $program = Join-Path $new 'dorack-agent.exe'
  try { Invoke-WebRequest -UseBasicParsing -Uri "$from/dorack-agent-windows-amd64.exe" -OutFile $program }
  catch { throw "dorack-agent: the download failed: $($_.Exception.Message)" }
  if ((Get-FileHash -LiteralPath $program -Algorithm SHA256).Hash -ne $sha256) {
    throw 'dorack-agent: the download is damaged or not the expected file; nothing was installed'
  }
  $options = @('install')
  if ($Url) { $options += '--url', $Url }
  if ($Code) { $options += '--code', $Code }
  if ($Processes) { $options += '--processes' }
  if ($Updates) { $options += '--updates' }
  Start-Agent $program $options
} finally { Remove-Folder $new }
