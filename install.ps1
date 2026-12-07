# Install Tony's Tools into the current user's CEP extensions folder.
# Run from anywhere:
#   powershell -ExecutionPolicy Bypass -File install.ps1
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Repair
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Silent
#
# The installer copies the same runtime allowlist package.ps1 ships (CSXS, css,
# js, jsx, index.html, LICENSE). It never copies README, *.ps1, .debug, dist/,
# assets/ or the ref-* development dumps.

[CmdletBinding()]
param(
    [switch]$Uninstall,
    [switch]$Repair,
    [switch]$Silent
)

$ErrorActionPreference = 'Stop'

$SourceRoot = $PSScriptRoot
$Target = Join-Path $env:APPDATA 'Adobe\CEP\extensions\Tony-Tools'
$runtimeDirectories = @('CSXS', 'css', 'js', 'jsx')
$runtimeFiles = @('index.html', 'LICENSE')

function Say([string]$message) {
    if (-not $Silent) { Write-Output $message }
}

if ($Uninstall) {
    if (Test-Path -LiteralPath $Target) {
        Remove-Item -LiteralPath $Target -Recurse -Force
        Say "Removed $Target"
    } else {
        Say "Nothing to remove: $Target does not exist."
    }
    Say "PlayerDebugMode was left unchanged."
    return
}

foreach ($dir in $runtimeDirectories) {
    if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot $dir))) {
        throw "Missing runtime directory: $dir - run install.ps1 from the repository root."
    }
}
foreach ($file in $runtimeFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot $file))) {
        throw "Missing runtime file: $file - run install.ps1 from the repository root."
    }
}

New-Item -ItemType Directory -Path $Target -Force | Out-Null

if ($Repair) {
    foreach ($dir in $runtimeDirectories) {
        $dest = Join-Path $Target $dir
        if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
    }
}

foreach ($dir in $runtimeDirectories) {
    Copy-Item -LiteralPath (Join-Path $SourceRoot $dir) -Destination $Target -Recurse -Force
}
foreach ($file in $runtimeFiles) {
    Copy-Item -LiteralPath (Join-Path $SourceRoot $file) -Destination $Target -Force
}

Say "Installed to $Target"

# PlayerDebugMode is a String value with the text 1, per CEP runtime.
$runtimes = @('CSXS.9', 'CSXS.10', 'CSXS.11')
$configured = @()
foreach ($runtime in $runtimes) {
    $key = "HKCU:\Software\Adobe\$runtime"
    if (Test-Path -LiteralPath $key) {
        New-ItemProperty -Path $key -Name 'PlayerDebugMode' -Value '1' -PropertyType String -Force | Out-Null
        $configured += $runtime
    }
}
if ($configured.Count -gt 0) {
    Say ("PlayerDebugMode=1 set for: " + ($configured -join ', '))
} else {
    Say "No CSXS.9/10/11 registry keys found. Start After Effects once, then run install.ps1 -Repair."
}

Say ""
Say "Next steps:"
Say "  1. Restart After Effects."
Say "  2. Open Window > Extensions > Tony's Tools."
Say "  3. Check the status bar: it should read AE <version> // ONLINE."
Say "  4. Open Settings > Run Self-Test to confirm every host function is present."
Say ""
Say "Remove the panel with: powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall"
