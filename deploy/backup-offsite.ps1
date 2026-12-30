<#
  Daily off-site copy of what cannot be rebuilt, from the VPS to this PC:

    databases/*.sql.gz   newest nightly dump of every database, plus the roles
    site-files.tar.gz    every site's persistent shared/ folder (the /data mount)

  Everything is streamed over SSH, so it needs no free space on the VPS.
  A run is written to <OutDir>\<stamp>.partial and renamed only after every file
  has been checked, so a folder without ".partial" is a complete backup.
  Older backups are removed only after a successful run.

  Site code is not included (it is in Git), nor are the sites' environment
  settings.

    powershell -ExecutionPolicy Bypass -File deploy/backup-offsite.ps1
    powershell -ExecutionPolicy Bypass -File deploy/backup-offsite.ps1 -Keep 30
#>
param(
  [string]$HostName     = $(if ($env:SOMETING_VPS_HOST) { $env:SOMETING_VPS_HOST } else { "95.217.223.133" }),
  [string]$User         = $(if ($env:SOMETING_VPS_USER) { $env:SOMETING_VPS_USER } else { "root" }),
  [string]$IdentityFile = $(if ($env:SOMETING_SSH_KEY)  { $env:SOMETING_SSH_KEY }  else { "$env:USERPROFILE\.ssh\allio_hetzner" }),
  [string]$RemoteHostingRoot = "/srv/hosting",
  [string]$OutDir = "",
  # How many complete backups to keep.
  [ValidateRange(1, 365)][int]$Keep = 14,
  # A nightly dump older than this means the VPS backup job has stopped working.
  [ValidateRange(1, 240)][int]$MaxAgeHours = 36
)

$ErrorActionPreference = "Stop"
if (-not $OutDir) { $OutDir = Join-Path (Split-Path $PSScriptRoot -Parent) "_BACKUP\daily" }
if ($RemoteHostingRoot -notmatch '^/[a-zA-Z0-9/_.-]+$') { throw "RemoteHostingRoot must be an absolute posix path." }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$logFile = Join-Path $OutDir "backup.log"
$stamp   = Get-Date -Format "yyyy-MM-dd_HHmm"
$partial = Join-Path $OutDir "$stamp.partial"

function Write-Log([string]$text) {
  $line = "{0}  {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $text
  Write-Host $line
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
}

function Show-Failure([string]$text) {
  try {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
    $nodes = $xml.GetElementsByTagName("text")
    $nodes.Item(0).AppendChild($xml.CreateTextNode("Hosting backup failed")) | Out-Null
    $nodes.Item(1).AppendChild($xml.CreateTextNode($text)) | Out-Null
    $app = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe"
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show((New-Object Windows.UI.Notifications.ToastNotification $xml))
  } catch { }
}

# Runs a bash script on the VPS with its output written straight to a file:
# PowerShell pipelines would corrupt binary data.
function Save-Remote([string]$script, [string]$file, [int]$timeoutMinutes) {
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($script.Replace("`r`n", "`n")))
  $errFile = "$file.err"
  $sshArgs = @("-i", "`"$IdentityFile`"", "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=20",
    "-o", "ServerAliveCountMax=6", "$User@$HostName", "`"echo $b64 | base64 -d | bash`"")
  $p = Start-Process ssh.exe -ArgumentList $sshArgs -NoNewWindow -PassThru -RedirectStandardOutput $file -RedirectStandardError $errFile
  $null = $p.Handle # keeps ExitCode readable after exit
  if (-not $p.WaitForExit($timeoutMinutes * 60000)) { $p.Kill(); throw "timed out after $timeoutMinutes minutes" }
  $p.WaitForExit()
  $message = (Get-Content -LiteralPath $errFile -Raw -ErrorAction SilentlyContinue)
  Remove-Item -LiteralPath $errFile -Force -ErrorAction SilentlyContinue
  if ($p.ExitCode -ne 0) { throw ("ssh exited with {0}: {1}" -f $p.ExitCode, "$message".Trim()) }
}

# Reads the whole file (which checks its CRC) and returns the end of the text.
function Get-GzipTail([string]$file) {
  $stream = New-Object IO.Compression.GZipStream([IO.File]::OpenRead($file), [IO.Compression.CompressionMode]::Decompress)
  try {
    $buffer = New-Object byte[] 1048576; $tail = ""
    while (($n = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
      $take = [Math]::Min($n, 400)
      $tail += [Text.Encoding]::ASCII.GetString($buffer, $n - $take, $take)
      if ($tail.Length -gt 800) { $tail = $tail.Substring($tail.Length - 800) }
    }
    return $tail
  } finally { $stream.Dispose() }
}

$mutex = New-Object Threading.Mutex($false, "Local\SometingOffsiteBackup")
if (-not $mutex.WaitOne(0)) { Write-Log "Another backup is already running."; exit 0 }
try {
  if (-not (Test-Path -LiteralPath $IdentityFile)) { throw "SSH key not found: $IdentityFile" }
  Write-Log "Backup started"
  Get-ChildItem -LiteralPath $OutDir -Directory | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}_\d{4}\.partial$' } | Remove-Item -Recurse -Force
  $dbDir = Join-Path $partial "databases"
  New-Item -ItemType Directory -Force -Path $dbDir | Out-Null

  # 1) Newest dump per database, with checksums made on the VPS
  $dbTar = Join-Path $partial "databases.tar"
  $dbScript = @'
set -euo pipefail
cd "__ROOT__/backups"
list=$(find . -maxdepth 1 -name 'postgres-*.sql.gz' -mmin -__MINUTES__ -printf '%T@ %f\n' | sort -rn | cut -d' ' -f2- | awk '{k=$0; sub(/-[0-9]{14}\..*/,"",k); if(!s[k]++) print}')
if [ -z "$list" ]; then echo "no database dump from the last __HOURS__ hours on the VPS" >&2; exit 3; fi
sums=$(mktemp -d); trap 'rm -rf "$sums"' EXIT
sha256sum $list > "$sums/SHA256SUMS"
tar cf - $list -C "$sums" SHA256SUMS
'@
  $dbScript = $dbScript.Replace("__ROOT__", $RemoteHostingRoot).Replace("__MINUTES__", "$($MaxAgeHours * 60)").Replace("__HOURS__", "$MaxAgeHours")
  Save-Remote $dbScript $dbTar 15
  & "$env:SystemRoot\System32\tar.exe" -xf $dbTar -C $dbDir
  if ($LASTEXITCODE -ne 0) { throw "could not unpack the database dumps" }
  Remove-Item -LiteralPath $dbTar -Force
  $sums = @(Get-Content -LiteralPath (Join-Path $dbDir "SHA256SUMS") | Where-Object { $_ })
  foreach ($line in $sums) {
    $hash, $name = $line -split '\s+\*?', 2
    $file = Join-Path $dbDir $name
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $hash) { throw "$name does not match the copy on the VPS" }
    if ((Get-GzipTail $file) -notmatch 'dump complete') { throw "$name is an incomplete dump" }
  }
  if (-not ($sums -match 'postgres-globals-')) { throw "the database roles (postgres-globals) are missing" }

  # 2) Site files. tar exits with 1 when a live site changed a file meanwhile.
  $files = Join-Path $partial "site-files.tar.gz"
  $fileScript = @'
set -uo pipefail
cd "__ROOT__/sites" || exit 3
tar czf - */shared; code=$?
[ "$code" -le 1 ] || exit "$code"
'@
  Save-Remote $fileScript.Replace("__ROOT__", $RemoteHostingRoot) $files 45
  $entries = @(& "$env:SystemRoot\System32\tar.exe" -tzf $files)
  if ($LASTEXITCODE -ne 0 -or $entries.Count -eq 0) { throw "the site files archive is damaged" }

  Rename-Item -LiteralPath $partial -NewName $stamp
  $done = Join-Path $OutDir $stamp
  $size = (Get-ChildItem -LiteralPath $done -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
  Write-Log ("Backup complete: {0} dumps, {1} site files, {2:N0} MB in {3}" -f $sums.Count, $entries.Count, $size, $done)

  # 3) Retention: only folders this script made
  Get-ChildItem -LiteralPath $OutDir -Directory | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}_\d{4}$' } |
    Sort-Object Name -Descending | Select-Object -Skip $Keep | ForEach-Object {
      Remove-Item -LiteralPath $_.FullName -Recurse -Force
      Write-Log "Removed old backup $($_.Name)"
    }
}
catch {
  Write-Log "FAILED: $($_.Exception.Message)"
  Show-Failure $_.Exception.Message
  exit 1
}
finally {
  $mutex.ReleaseMutex(); $mutex.Dispose()
}
