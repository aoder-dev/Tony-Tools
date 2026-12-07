# Consistency checks for the panel.
# Run from anywhere:
#   powershell -ExecutionPolicy Bypass -File check.ps1
#
# Checks:
#   1. CSXS/manifest.xml parses and declares an extension id.
#   2. Version consistency: manifest bundle, manifest extension, panel JS and
#      the panel's displayed version all agree.
#   3. No duplicate element ids in index.html.
#   4. Every $id("...") / getElementById("...") call site exists in index.html.
#   5. Every data-tab has a matching page-* element (and vice versa).
#   6. Every host function the panel calls is defined exactly once in host.jsx,
#      and no host function is defined twice.
#   7. Braces and parentheses balance with comments and strings removed.

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
foreach ($f in 'index.html', 'js/main.js', 'jsx/host.jsx', 'CSXS/manifest.xml') {
  if (-not (Test-Path (Join-Path $root $f))) { throw "Missing $root/$f - the script must stay at the repository root." }
}

$html = Get-Content (Join-Path $root 'index.html') -Raw
$js   = Get-Content (Join-Path $root 'js/main.js') -Raw
$jsx  = Get-Content (Join-Path $root 'jsx/host.jsx') -Raw

$failures = 0
function Fail([string]$message) { $script:failures++; "FAIL: $message" }
function Pass([string]$message) { "OK:   $message" }

# 1. Manifest.
$manifestVersion = $null
$extensionVersion = $null
try {
  [xml]$doc = Get-Content (Join-Path $root 'CSXS/manifest.xml') -Raw
  $extId = $doc.ExtensionManifest.ExtensionList.Extension.Id
  if (-not $extId) { Fail 'manifest has no extension id' } else { Pass "manifest parses (extension=$extId)" }
  $manifestVersion = [string]$doc.ExtensionManifest.ExtensionBundleVersion
  $extensionVersion = [string]$doc.ExtensionManifest.ExtensionList.Extension.Version
} catch {
  Fail "manifest does not parse: $_"
}

# 2. Version consistency.
$panelVersion = ''
$m = [regex]::Match($js, 'var\s+PANEL_VERSION\s*=\s*"([^"]+)"')
if ($m.Success) { $panelVersion = $m.Groups[1].Value } else { Fail 'js/main.js has no PANEL_VERSION constant' }
$htmlVersion = ''
$m = [regex]::Match($html, 'data-version="([^"]+)"')
if ($m.Success) { $htmlVersion = $m.Groups[1].Value } else { Fail 'index.html has no data-version on the version element' }
$versions = @($manifestVersion, $extensionVersion, $panelVersion, $htmlVersion)
if (-not $panelVersion -or -not $htmlVersion) { }
elseif (($versions | Sort-Object -Unique).Count -eq 1) {
  Pass "version consistent ($($versions[0]) in manifest, main.js and index.html)"
} else {
  Fail ("version mismatch: manifest bundle=$manifestVersion, manifest extension=$extensionVersion, main.js=$panelVersion, index.html=$htmlVersion")
}
if ($htmlVersion -and ($html -notmatch ([regex]::Escape("v$htmlVersion")))) {
  Fail "index.html does not display v$htmlVersion"
}

# 3. Duplicate ids.
$htmlIds = [regex]::Matches($html, '\bid="([^"]+)"') | ForEach-Object { $_.Groups[1].Value }
$dupes = @($htmlIds | Group-Object | Where-Object { $_.Count -gt 1 } | ForEach-Object { $_.Name })
if ($dupes.Count -gt 0) { Fail ('duplicate element ids: ' + ($dupes -join ', ')) }
else { Pass "element ids unique ($($htmlIds.Count) ids)" }

# 4. Every id referenced from main.js exists in index.html.
$idRefs = @()
$idRefs += [regex]::Matches($js, '\$id\("([A-Za-z0-9_\-]+)"\)') | ForEach-Object { $_.Groups[1].Value }
$idRefs += [regex]::Matches($js, 'getElementById\("([A-Za-z0-9_\-]+)"\)') | ForEach-Object { $_.Groups[1].Value }
$idRefs = @($idRefs | Sort-Object -Unique)
$missingIds = @($idRefs | Where-Object { $html -notmatch ('id="' + [regex]::Escape($_) + '"') })
if ($missingIds.Count -gt 0) { Fail ('ids referenced from main.js but missing in index.html: ' + ($missingIds -join ', ')) }
else { Pass "element ids OK ($($idRefs.Count) call sites resolved)" }

# 5. data-tab -> page-* mapping (both directions).
$tabs = @([regex]::Matches($html, 'data-tab="([^"]+)"') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
$pages = @([regex]::Matches($html, 'id="page-([^"]+)"') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
$tabProblems = @()
foreach ($tab in $tabs) { if ($pages -notcontains $tab) { $tabProblems += "tab '$tab' has no page-$tab" } }
foreach ($page in $pages) { if ($tabs -notcontains $page) { $tabProblems += "page-$page has no data-tab" } }
if ($tabProblems.Count -gt 0) { Fail ($tabProblems -join '; ') }
else { Pass "tab/page mapping OK ($($tabs.Count) tabs)" }

# 6. Host functions: parsed from main.js, defined exactly once in host.jsx.
$hostCalls = @()
$hostCalls += [regex]::Matches($js, 'callHost\(\s*["'']([A-Za-z_][A-Za-z0-9_]*)') | ForEach-Object { $_.Groups[1].Value }
$hostCalls += [regex]::Matches($js, 'evalScript\(\s*["'']([A-Za-z_][A-Za-z0-9_]*)') | ForEach-Object { $_.Groups[1].Value }
$hostCalls = @($hostCalls | Sort-Object -Unique)
if ($hostCalls.Count -eq 0) { Fail 'no host calls parsed from js/main.js' }
foreach ($fn in $hostCalls) {
  $count = ([regex]::Matches($jsx, "(?m)^function\s+$fn\s*\(")).Count
  if ($count -ne 1) { Fail "host function $fn is defined $count times (expected 1)" }
}
if ($hostCalls.Count -gt 0) { Pass "host functions called from main.js are defined once ($($hostCalls.Count) functions)" }

$allDefinitions = [regex]::Matches($jsx, '(?m)^function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(') |
  ForEach-Object { $_.Groups[1].Value }
$doubleDefined = @($allDefinitions | Group-Object | Where-Object { $_.Count -gt 1 } | ForEach-Object { $_.Name })
if ($doubleDefined.Count -gt 0) { Fail ('host functions defined more than once: ' + ($doubleDefined -join ', ')) }
else { Pass "no duplicate host function definitions ($($allDefinitions.Count) functions)" }

# 7. Brace/parenthesis balance with comments, string literals and regex
#    literals removed (strings and regex bodies are not code structure).
function Get-CodeBalance([string]$text) {
  $sb = New-Object System.Text.StringBuilder
  $i = 0
  $n = $text.Length
  $lastSig = ''
  while ($i -lt $n) {
    $c = $text[$i]
    if ($c -eq '/' -and ($i + 1) -lt $n -and $text[$i + 1] -eq '/') {
      while ($i -lt $n -and $text[$i] -ne "`n") { $i++ }
      continue
    }
    if ($c -eq '/' -and ($i + 1) -lt $n -and $text[$i + 1] -eq '*') {
      $i += 2
      while (($i + 1) -lt $n -and -not ($text[$i] -eq '*' -and $text[$i + 1] -eq '/')) { $i++ }
      $i += 2
      continue
    }
    if ($c -eq '/') {
      # Division and regex are told apart by the previous significant
      # character, plus the keywords that can precede a regular expression.
      $isRegex = ($lastSig -eq '' -or ('([{,;:=!&|?+-*%~^<>').Contains([string]$lastSig))
      if (-not $isRegex) {
        $tail = $sb.ToString()
        if ($tail -match '(^|[^\w\$])(return|typeof|instanceof|case|delete|void|in|of|throw|else|do|yield|await)\s*$') {
          $isRegex = $true
        }
      }
      if ($isRegex) {
        $i++
        $inClass = $false
        while ($i -lt $n) {
          $ch = $text[$i]
          if ($ch -eq '\') { $i += 2; continue }
          if ($ch -eq '[') { $inClass = $true; $i++; continue }
          if ($ch -eq ']') { $inClass = $false; $i++; continue }
          if ($ch -eq '/' -and -not $inClass) { $i++; break }
          $i++
        }
        continue
      }
    }
    if ($c -eq '"' -or $c -eq "'") {
      $quote = $c
      $i++
      while ($i -lt $n) {
        if ($text[$i] -eq '\') { $i += 2; continue }
        if ($text[$i] -eq $quote) { $i++; break }
        $i++
      }
      continue
    }
    [void]$sb.Append($c)
    if (-not [char]::IsWhiteSpace($c)) { $lastSig = [string]$c }
    $i++
  }
  $t = $sb.ToString()
  [pscustomobject]@{
    OB = ([regex]::Matches($t, '\{')).Count
    CB = ([regex]::Matches($t, '\}')).Count
    OP = ([regex]::Matches($t, '\(')).Count
    CP = ([regex]::Matches($t, '\)')).Count
  }
}
foreach ($item in @(@('host.jsx', $jsx), @('main.js', $js))) {
  $fileName = $item[0]
  $b = Get-CodeBalance $item[1]
  if ($b.OB -eq $b.CB -and $b.OP -eq $b.CP) {
    Pass "$fileName balanced (braces $($b.OB)/$($b.CB), parens $($b.OP)/$($b.CP))"
  } else {
    Fail "$fileName UNBALANCED (braces $($b.OB)/$($b.CB), parens $($b.OP)/$($b.CP))"
  }
}

""
if ($failures -gt 0) {
  "$failures check(s) failed."
  exit 1
}
"All checks passed."
