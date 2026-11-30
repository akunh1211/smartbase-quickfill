param(
  [int]$MinAppVersionCode = 19,
  [string]$Remote = "origin",
  [string]$Branch = "release"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$Root = $PSScriptRoot
$SourceScript = Join-Path $Root "smartbase-quickfill.user.js"
$RawScriptUrl = "https://raw.githubusercontent.com/akunh1211/smartbase-quickfill/$Branch/ota/quickfill.js"

function Assert-Ok($StepName) {
  if ($LASTEXITCODE -ne 0) {
    throw "$StepName failed with exit code $LASTEXITCODE"
  }
}

if (!(Test-Path $SourceScript)) {
  throw "Source script not found: $SourceScript"
}

# Normalize to LF and UTF-8 without BOM so SHA-256 matches GitHub raw blob bytes regardless of core.autocrlf
$ScriptText = [System.IO.File]::ReadAllText($SourceScript, [System.Text.Encoding]::UTF8)
$NormalizedScript = $ScriptText -replace "`r`n", "`n"

# (a) Read version from the @version line of smartbase-quickfill.user.js
if ($NormalizedScript -notmatch '(?m)^//\s*@version\s+([0-9]+\.[0-9]+\.[0-9]+)\s*$') {
  throw "Could not find a valid '// @version x.y.z' line in $SourceScript"
}
$Version = $Matches[1]

if ($NormalizedScript -notmatch "const\s+SCRIPT_VERSION\s*=\s*'([^']+)'") {
  throw "Could not find 'const SCRIPT_VERSION = ''x.y.z''' in $SourceScript"
}
$ConstVersion = $Matches[1]
if ($ConstVersion -ne $Version) {
  throw "Version mismatch: @version is '$Version' but SCRIPT_VERSION is '$ConstVersion'. Update both before publishing."
}

if ($NormalizedScript -notmatch "__SMARTBASE_QUICKFILL_LOADED__") {
  throw "Source script $SourceScript is missing expected marker __SMARTBASE_QUICKFILL_LOADED__"
}

# Verify git repository and check remote/local state of the release branch
& git -C $Root rev-parse --is-inside-work-tree | Out-Null
Assert-Ok "git rev-parse"

$RemoteRef = (& git -C $Root ls-remote --heads $Remote $Branch)
Assert-Ok "git ls-remote"
$RemoteExists = -not [string]::IsNullOrWhiteSpace(($RemoteRef -join ""))

if ($RemoteExists) {
  & git -C $Root fetch $Remote "refs/heads/${Branch}:refs/remotes/${Remote}/${Branch}"
  Assert-Ok "git fetch"
}

& git -C $Root show-ref --verify --quiet "refs/heads/$Branch"
$LocalExists = ($LASTEXITCODE -eq 0)

$WorktreeDir = Join-Path ([System.IO.Path]::GetTempPath()) ("sb-ota-release-" + [System.Guid]::NewGuid().ToString("N"))

try {
  if ($LocalExists -and $RemoteExists) {
    & git -C $Root worktree add $WorktreeDir $Branch
    Assert-Ok "git worktree add"
    & git -C $WorktreeDir merge --ff-only "$Remote/$Branch"
    Assert-Ok "git merge --ff-only"
  } elseif ((-not $LocalExists) -and $RemoteExists) {
    & git -C $Root worktree add -b $Branch $WorktreeDir "$Remote/$Branch"
    Assert-Ok "git worktree add -b"
  } elseif ($LocalExists -and (-not $RemoteExists)) {
    & git -C $Root worktree add $WorktreeDir $Branch
    Assert-Ok "git worktree add"
  } else {
    # First-time setup: create a dedicated orphan release branch with no history from main
    & git -C $Root worktree add --detach $WorktreeDir HEAD
    Assert-Ok "git worktree add --detach"
    & git -C $WorktreeDir checkout --orphan $Branch
    Assert-Ok "git checkout --orphan"
    & git -C $WorktreeDir rm -rf --ignore-unmatch .
    Assert-Ok "git rm"
    Get-ChildItem -Path $WorktreeDir -Force | Where-Object { $_.Name -ne ".git" } | Remove-Item -Recurse -Force
  }

  $OtaDir = Join-Path $WorktreeDir "ota"
  New-Item -ItemType Directory -Force -Path $OtaDir | Out-Null

  # Refuse to publish when the new version is not strictly greater than the existing release latest.json version
  $OtaManifestPath = Join-Path $OtaDir "latest.json"
  if (Test-Path $OtaManifestPath) {
    $ExistingManifestText = [System.IO.File]::ReadAllText($OtaManifestPath, [System.Text.Encoding]::UTF8)
    $ExistingManifest = $ExistingManifestText | ConvertFrom-Json
    if ($ExistingManifest -and $ExistingManifest.version) {
      $ExistingVersionStr = [string]$ExistingManifest.version
      if ($ExistingVersionStr -match '^[0-9]+\.[0-9]+(\.[0-9]+)?$') {
        if (([version]$Version) -le ([version]$ExistingVersionStr)) {
          throw "Refusing to publish: new version '$Version' must be strictly greater than existing release version '$ExistingVersionStr' in ota/latest.json."
        }
      }
    }
  }

  # (b) Copy script to ota/quickfill.js (UTF-8 without BOM, LF)
  $OtaScriptPath = Join-Path $OtaDir "quickfill.js"
  $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($OtaScriptPath, $NormalizedScript, $Utf8NoBom)

  # (c) Compute SHA-256 of ota/quickfill.js and write ota/latest.json
  $Sha256 = (Get-FileHash -Path $OtaScriptPath -Algorithm SHA256).Hash.ToLowerInvariant()

  $ManifestObj = [ordered]@{
    version           = $Version
    url               = $RawScriptUrl
    sha256            = $Sha256
    minAppVersionCode = $MinAppVersionCode
  }
  $ManifestJson = (($ManifestObj | ConvertTo-Json -Depth 2) -replace "`r`n", "`n") + "`n"
  [System.IO.File]::WriteAllText($OtaManifestPath, $ManifestJson, $Utf8NoBom)

  # (d) Commit only ota/quickfill.js and ota/latest.json to the release branch and push
  & git -C $WorktreeDir add -- "ota/quickfill.js" "ota/latest.json"
  Assert-Ok "git add"

  & git -C $WorktreeDir diff --cached --quiet
  if ($LASTEXITCODE -ne 0) {
    & git -C $WorktreeDir commit -m "OTA release v$Version"
    Assert-Ok "git commit"
  }

  & git -C $WorktreeDir push -u $Remote $Branch
  Assert-Ok "git push"

  # (e) Print Hebrew confirmation
  Write-Host "פורסם! גרסה $Version תגיע לטלפונים בהפעלה הבאה של האפליקציה"
  Write-Host "SHA-256: $Sha256"
} finally {
  $ErrorActionPreference = "Continue"
  if (Test-Path $WorktreeDir) {
    & git -C $Root worktree remove --force $WorktreeDir 2>$null
    if (Test-Path $WorktreeDir) {
      Remove-Item -Recurse -Force $WorktreeDir -ErrorAction SilentlyContinue
    }
  }
}
