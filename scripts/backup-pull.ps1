<#
.SYNOPSIS
  Pulls a full copy of every original upload and the latest database from the
  memorial site onto this PC.

.DESCRIPTION
  Safe to run as often as you like: files you already have (same size, and
  checked once against the site's checksum) are skipped. Interrupted downloads
  resume where they stopped.

  Get a token in the site's Admin -> People -> Backup tokens.

  Example:
    powershell -ExecutionPolicy Bypass -File scripts\backup-pull.ps1 -Site https://memorial.example.org

  The token can be passed with -Token, set in the MEMORIAL_TOKEN
  environment variable, or typed when prompted. The site can also come from
  MEMORIAL_SITE. The token is never printed.

.PARAMETER Site
  Base address of the site.
.PARAMETER Token
  Backup token (starts with rmb_).
.PARAMETER Dest
  Folder to keep the backup in. Default: Documents\Memorial backup.
#>
param(
  [string]$Site,
  [string]$Token,
  [string]$Dest = "$HOME\Documents\Memorial backup"
)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

if (-not $Site) { $Site = $env:MEMORIAL_SITE }
if (-not $Site) { Write-Host 'Please give -Site https://... (or set MEMORIAL_SITE).' -ForegroundColor Red; exit 1 }
$Site = $Site.TrimEnd('/')

if (-not $Token) { $Token = $env:MEMORIAL_TOKEN }
if (-not $Token) {
  $sec = Read-Host -Prompt 'Backup token' -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try { $Token = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
if (-not $Token) { Write-Host 'No token given.' -ForegroundColor Red; exit 1 }
$Token = $Token.Trim()

class AuthFailed : System.Exception { }

function New-Dir([string]$p) {
  if (-not (Test-Path -LiteralPath $p)) { New-Item -ItemType Directory -Path $p -Force | Out-Null }
}

function Get-AbsUrl([string]$u) {
  if ($u -match '^https?://') { return $u }
  if (-not $u.StartsWith('/')) { $u = '/' + $u }
  return $Site + $u
}

function Get-StatusCode($ex) {
  $r = $null
  if ($ex.Exception -and ($ex.Exception.PSObject.Properties.Name -contains 'Response')) { $r = $ex.Exception.Response }
  if ($r) { return [int]$r.StatusCode }
  return 0
}

# Downloads $url to $target (via $target.part, resuming). Returns nothing; throws on failure.
function Receive-File([string]$url, [string]$target, [long]$expectedSize, [string]$label) {
  $part = $target + '.part'
  New-Dir (Split-Path -Parent $target)
  $existing = 0L
  if (Test-Path -LiteralPath $part) { $existing = (Get-Item -LiteralPath $part).Length }
  if ($expectedSize -gt 0 -and $existing -gt $expectedSize) { Remove-Item -LiteralPath $part -Force; $existing = 0L }

  $req = [System.Net.HttpWebRequest]::Create($url)
  $req.Method = 'GET'
  $req.Headers.Add('Authorization', 'Bearer ' + $Token)
  $req.UserAgent = 'memorial-backup-pull/1'
  $req.AllowAutoRedirect = $true
  $req.Timeout = 60000
  $req.ReadWriteTimeout = 120000
  $req.AutomaticDecompression = [System.Net.DecompressionMethods]::None
  if ($existing -gt 0) { $req.AddRange([long]$existing) }

  $resp = $null
  try {
    try { $resp = $req.GetResponse() }
    catch [System.Net.WebException] {
      $code = 0
      if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
      if ($code -eq 401) { throw (New-Object AuthFailed) }
      if ($code -eq 416 -and $existing -gt 0) {
        # Range not satisfiable: our .part is bad or already complete. Start over.
        Remove-Item -LiteralPath $part -Force
        throw 'Server rejected the resume range; will restart.'
      }
      throw
    }

    $status = [int]$resp.StatusCode
    $mode = [System.IO.FileMode]::Create
    $offset = 0L
    if ($status -eq 206 -and $existing -gt 0) { $mode = [System.IO.FileMode]::Append; $offset = $existing }
    # status 200: server ignored the range, restart from 0 (Create truncates)

    $total = $expectedSize
    if ($total -le 0 -and $resp.ContentLength -gt 0) { $total = $resp.ContentLength + $offset }

    $in = $resp.GetResponseStream()
    $out = New-Object System.IO.FileStream($part, $mode, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    try {
      $buf = New-Object byte[] (1MB)
      $done = $offset
      $showProgress = ($total -gt 20MB)
      $lastTick = [Environment]::TickCount
      while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
        $out.Write($buf, 0, $n)
        $done += $n
        if ($showProgress -and (([Environment]::TickCount - $lastTick) -gt 500)) {
          $lastTick = [Environment]::TickCount
          $pct = [int](100 * $done / $total)
          if ($pct -gt 100) { $pct = 100 }
          Write-Progress -Activity "Downloading $label" -Status ('{0:N1} / {1:N1} MB' -f ($done / 1MB), ($total / 1MB)) -PercentComplete $pct
        }
      }
    }
    finally {
      $out.Dispose()
      $in.Dispose()
      if ($showProgress) { Write-Progress -Activity "Downloading $label" -Completed }
    }
  }
  finally { if ($resp) { $resp.Close() } }
}

# Download with retries + verification, then move into place.
function Save-Verified([string]$url, [string]$target, [long]$size, [string]$sha, [string]$label) {
  $part = $target + '.part'
  $lastErr = ''
  for ($attempt = 1; $attempt -le 4; $attempt++) {
    try {
      Receive-File -url $url -target $target -expectedSize $size -label $label
      $len = (Get-Item -LiteralPath $part).Length
      if ($size -gt 0 -and $len -ne $size) {
        if ($len -gt $size) { Remove-Item -LiteralPath $part -Force }
        throw "size is $len, expected $size"
      }
      if ($sha) {
        $h = (Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash.ToLower()
        if ($h -ne $sha.ToLower()) {
          Remove-Item -LiteralPath $part -Force
          throw 'checksum mismatch'
        }
      }
      if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force }
      Move-Item -LiteralPath $part -Destination $target
      return $null
    }
    catch {
      if ($_.Exception -is [AuthFailed]) { throw }
      $lastErr = $_.Exception.Message
      if ($attempt -lt 4) { Start-Sleep -Seconds ([math]::Pow(2, $attempt)) }
    }
  }
  return $lastErr
}

New-Dir $Dest
New-Dir (Join-Path $Dest 'manifests')
New-Dir (Join-Path $Dest 'db')
New-Dir (Join-Path $Dest 'media')

Write-Host "Backing up $Site"
Write-Host "Into       $Dest"
Write-Host ''

$failed = 0
$newCount = 0
$haveCount = 0
$dbNote = 'none on the server'

try {
  # ---- manifest ----
  $manifestText = $null
  $ok = $false
  for ($a = 1; $a -le 4 -and -not $ok; $a++) {
    try {
      $wc = New-Object System.Net.WebClient
      $wc.Headers.Add('Authorization', 'Bearer ' + $Token)
      $wc.Headers.Add('User-Agent', 'memorial-backup-pull/1')
      $wc.Encoding = [System.Text.Encoding]::UTF8
      $manifestText = $wc.DownloadString("$Site/api/backup/manifest")
      $ok = $true
    }
    catch {
      $code = Get-StatusCode $_
      if ($code -eq 401) { throw (New-Object AuthFailed) }
      if ($a -eq 4) { throw "Could not fetch the manifest: $($_.Exception.Message)" }
      Start-Sleep -Seconds ([math]::Pow(2, $a))
    }
  }
  $manifest = $manifestText | ConvertFrom-Json
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $manifestPath = Join-Path $Dest "manifests\manifest-$stamp.json"
  [System.IO.File]::WriteAllText($manifestPath, $manifestText, (New-Object System.Text.UTF8Encoding($false)))
  $mediaList = @($manifest.media)
  Write-Host ("Manifest saved. {0} media file(s) on the site." -f $mediaList.Count)

  # ---- database ----
  if ($manifest.db) {
    $dbFile = [string]$manifest.db.file
    $dbTarget = Join-Path $Dest ("db\" + $dbFile)
    $dbSize = [long]$manifest.db.bytes
    if ((Test-Path -LiteralPath $dbTarget) -and ((Get-Item -LiteralPath $dbTarget).Length -eq $dbSize)) {
      Write-Host "Database $dbFile already saved."
      $dbNote = "$dbFile (already had)"
    }
    else {
      Write-Host "Downloading database $dbFile ..."
      $err = Save-Verified -url (Get-AbsUrl $manifest.db.url) -target $dbTarget -size $dbSize -sha $null -label $dbFile
      if ($err) { Write-Host "  FAILED: $err" -ForegroundColor Red; $failed++; $dbNote = "$dbFile (FAILED)" }
      else { $dbNote = "$dbFile (new)" }
    }
  }

  # ---- verified.json ----
  $verifiedPath = Join-Path $Dest 'verified.json'
  $verified = @{}
  if (Test-Path -LiteralPath $verifiedPath) {
    try {
      $obj = Get-Content -LiteralPath $verifiedPath -Raw | ConvertFrom-Json
      if ($obj) { foreach ($p in $obj.PSObject.Properties) { $verified[$p.Name] = [string]$p.Value } }
    } catch { Write-Host 'verified.json was unreadable; starting it fresh.' -ForegroundColor Yellow }
  }
  function Save-Verified-Map {
    $o = [ordered]@{}
    foreach ($k in ($verified.Keys | Sort-Object)) { $o[$k] = $verified[$k] }
    $json = ($o | ConvertTo-Json)
    if (-not $json) { $json = '{}' }
    [System.IO.File]::WriteAllText($verifiedPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  }

  # ---- media ----
  $i = 0
  $sinceSave = 0
  foreach ($m in $mediaList) {
    $i++
    $id = [string]$m.id
    $ext = [string]$m.ext
    if ($ext.StartsWith('.')) { $ext = $ext.Substring(1) }
    $size = [long]$m.size
    $sha = ([string]$m.sha256).ToLower()
    $sub = $id.Substring(0, [math]::Min(2, $id.Length))
    $name = $id
    if ($ext) { $name = "$id.$ext" }
    $target = Join-Path $Dest "media\$sub\$name"

    if ((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target).Length -eq $size) -and ($verified[$id] -eq $sha)) {
      $haveCount++
      continue
    }
    # File present with right size but never hashed: hash it before deciding to re-download.
    if ((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target).Length -eq $size)) {
      $h = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLower()
      if ($h -eq $sha) { $verified[$id] = $sha; $haveCount++; $sinceSave++; continue }
      Remove-Item -LiteralPath $target -Force
    }

    Write-Host ("[{0}/{1}] {2} ({3:N1} MB)" -f $i, $mediaList.Count, $name, ($size / 1MB))
    $err = Save-Verified -url (Get-AbsUrl $m.url) -target $target -size $size -sha $sha -label $name
    if ($err) {
      Write-Host "  FAILED: $err" -ForegroundColor Red
      $failed++
    }
    else {
      $verified[$id] = $sha
      $newCount++
      $sinceSave++
    }
    if ($sinceSave -ge 25) { Save-Verified-Map; $sinceSave = 0 }
  }
  Save-Verified-Map
}
catch {
  if ($_.Exception -is [AuthFailed]) {
    Write-Host ''
    Write-Host 'The site said 401: the backup token is wrong or has been revoked.' -ForegroundColor Red
    Write-Host 'Make a new one in Admin -> People -> Backup tokens and try again.' -ForegroundColor Red
    exit 1
  }
  Write-Host ''
  Write-Host ("Backup stopped: " + $_.Exception.Message) -ForegroundColor Red
  exit 1
}

# ---- summary ----
$bytes = 0L
$files = Get-ChildItem -LiteralPath $Dest -Recurse -File -ErrorAction SilentlyContinue
if ($files) { $bytes = ($files | Measure-Object -Property Length -Sum).Sum }

Write-Host ''
Write-Host '---------------- Summary ----------------'
Write-Host ("Database : {0}" -f $dbNote)
Write-Host ("Media    : {0} new, {1} already had, {2} failed" -f $newCount, $haveCount, $failed)
Write-Host ("On disk  : {0:N1} MB" -f ($bytes / 1MB))
Write-Host ("Location : {0}" -f $Dest)
if ($failed -gt 0) {
  Write-Host 'Some files failed. Run the script again to retry them.' -ForegroundColor Yellow
  exit 1
}
Write-Host 'All done.' -ForegroundColor Green
exit 0
