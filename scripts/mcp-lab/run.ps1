# PowerShell 7 on Windows. All dependencies and outputs stay outside the checkout.
[CmdletBinding()]
param([switch]$Bench)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This lab measures Windows executables.' }
foreach ($tool in 'cargo', 'pnpm.cmd', 'node.exe') {
    Get-Command $tool -CommandType Application -ErrorAction Stop | Out-Null
}

$tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$work = Join-Path $tempRoot ("dorack-lab-" + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
Push-Location -LiteralPath $work
try {
    foreach ($file in 'tool.json', 'fixtures.json', 'client.mjs', 'rust/Cargo.toml', 'rust/Cargo.lock',
                      'rust/src/main.rs', 'rust/src/mock.rs', 'rust/src/proof.rs', 'rust/src/issuer.rs',
                      'rust/src/csr.rs', 'rust/src/enrollment.rs', 'rust/src/certificate.rs', 'rust/src/recovery.rs', 'rust/src/pickup.rs',
                      'rust/src/completion.rs', 'rust/src/device_tls.rs', 'rust/src/identity.rs', 'rust/src/rpc.rs',
                      'typescript/main.ts', 'typescript/package.json', 'typescript/pnpm-lock.yaml') {
        $dest = Join-Path $work $file
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $dest
    }
    Set-Location -LiteralPath (Join-Path $work 'typescript')
    pnpm.cmd install --ignore-workspace --ignore-scripts --frozen-lockfile
    if ($LASTEXITCODE) { throw 'Dependency installation failed' }
    node.exe node_modules/typescript/bin/tsc main.ts --noEmit --strict --target es2022 --moduleResolution bundler --module esnext --resolveJsonModule --skipLibCheck
    if ($LASTEXITCODE) { throw 'Type check failed' }
    node.exe node_modules/esbuild/bin/esbuild main.ts --bundle --platform=node --target=node22 --minify --outfile=mock.cjs --legal-comments=external
    if ($LASTEXITCODE) { throw 'Bundle failed' }

    Set-Location -LiteralPath (Join-Path $work 'rust')
    $target = Join-Path $work 'rust/target'
    cargo build --release --locked --target-dir $target -j 4
    if ($LASTEXITCODE) { throw 'Rust build failed' }

    Set-Location -LiteralPath $work
    if ($Bench) { node.exe client.mjs --bench }
    else { node.exe client.mjs }
    if ($LASTEXITCODE) { throw 'Lab checks failed' }
} finally {
    Pop-Location
    $actual = (Resolve-Path -LiteralPath $work).Path
    if ($actual -ne $work -or (Split-Path -Parent $actual) -ne $tempRoot.TrimEnd('\') -or
        (Split-Path -Leaf $actual) -notmatch '^dorack-lab-[0-9a-f]{32}$') { throw 'Unexpected build directory' }
    Remove-Item -LiteralPath $actual -Recurse -Force
}
