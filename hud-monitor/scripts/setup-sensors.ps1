<#
  HUD Monitor - sensor setup (CPU temperature, voltages, PSU power)

  Sets up LibreHardwareMonitor so HUD Monitor can read it:
    1. uses LibreHardwareMonitor.exe only from a folder that only administrators can change
       (Program Files), otherwise installs it there (winget machine scope, else the official release)
    2. with -Driver only: installs its PawnIO kernel driver (needed for CPU temperature and voltages)
    3. turns on its web server for this PC only (127.0.0.1:8085) with a random password, and adds a
       firewall rule that blocks the port from the network as a second safeguard
    4. registers a scheduled task "HUD Monitor Sensors" that starts it with admin rights at logon,
       so there is no UAC prompt every day, and starts it now.
  Everything it installs is recorded, so "-Mode uninstall -RemoveComponents" can remove it again.

  Usage (elevated):  powershell -ExecutionPolicy Bypass -File setup-sensors.ps1 [-Mode install|start|uninstall] [-Driver] [-RemoveComponents] [-LogFile path]
#>
param(
  [ValidateSet('install', 'start', 'uninstall')][string]$Mode = 'install',
  [string]$LogFile = "$env:ProgramData\HUD Monitor\sensor-setup.log",
  [switch]$Driver,
  [switch]$RemoveComponents,
  [switch]$Pause
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$TaskName = 'HUD Monitor Sensors'
$DataDir = "$env:ProgramData\HUD Monitor"
$AuthFile = Join-Path $DataDir 'sensor-auth.json'
$ComponentsFile = Join-Path $DataDir 'installed-components.json'
$FirewallRule = 'HUD Monitor - block sensor web server from the network'
$Port = 8085
$AuthUser = 'hudmonitor'
# The signed-in desktop user (who runs HUD Monitor), not the admin account that approved the UAC prompt.
$DesktopUser = $null
try { $DesktopUser = (Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).UserName } catch {}
if (-not $DesktopUser) { $DesktopUser = "$env:USERDOMAIN\$env:USERNAME" }
try { New-Item -ItemType Directory -Force -Path (Split-Path $LogFile) | Out-Null } catch {}

# Logging goes to the console directly, NOT to the pipeline: in PowerShell anything written to the
# pipeline inside a function becomes part of that function's return value.
function Log([string]$m) {
  $line = "$(Get-Date -Format s)  $m"
  [Console]::Out.WriteLine($line)
  try { Add-Content -Path $LogFile -Value $line -Encoding UTF8 } catch {}
}

# Keep only a single real path to LibreHardwareMonitor.exe from whatever a call returned.
function Select-Exe($value) {
  $hit = @($value) | Where-Object { $_ -is [string] -and $_ -match '[\\/]LibreHardwareMonitor\.exe$' -and (Test-Path -LiteralPath $_) } | Select-Object -Last 1
  if ($hit) { return [string]$hit }
  return $null
}

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# LibreHardwareMonitor runs with admin rights at every logon, so it may only come from a folder that
# ordinary users cannot change. A copy in Downloads, on the Desktop or in a user's own program folder
# could be swapped by any program, which would then run as administrator.
$TrustedRoots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
# Everyone, Authenticated Users, Users, INTERACTIVE, Power Users, Guests
$UntrustedSids = @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545', 'S-1-5-4', 'S-1-5-32-547', 'S-1-5-32-546')
# write data / create files, append / create folders, delete, change permissions, take ownership, generic write / all
$WriteMask = 0x2 -bor 0x4 -bor 0x10000 -bor 0x40000 -bor 0x80000 -bor 0x40000000 -bor 0x10000000

function Test-UnderTrustedRoot([string]$path) {
  foreach ($r in $TrustedRoots) { if ($path.StartsWith($r.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { return $true } }
  return $false
}

# $true when neither the file nor its folder can be changed by a non-administrator.
function Test-AdminOnly([string]$path) {
  foreach ($p in @($path, (Split-Path $path))) {
    try { $acl = Get-Acl -LiteralPath $p -ErrorAction Stop } catch { return $false }
    foreach ($ace in $acl.Access) {
      if ($ace.AccessControlType -ne 'Allow') { continue }
      if (($ace.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0) { continue }
      try { $sid = $ace.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $sid = '' }
      # well-known non-admin groups, and any individual account (S-1-5-21-...)
      $untrusted = ($UntrustedSids -contains $sid) -or ($sid -like 'S-1-5-21-*')
      if ($untrusted -and (([int64]$ace.FileSystemRights -band $WriteMask) -ne 0)) {
        Log "  $p is writable by $($ace.IdentityReference)"
        return $false
      }
    }
  }
  return $true
}

function Test-TrustedExe([string]$exe) {
  if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { return $false }
  if (-not (Test-UnderTrustedRoot $exe)) { Log "ignoring $exe (not under Program Files)"; return $false }
  if (-not (Test-AdminOnly $exe)) { Log "ignoring $exe (its folder can be changed without admin rights)"; return $false }
  return $true
}

function Find-LHM {
  $roots = @("$env:ProgramFiles\WinGet\Packages", "$env:ProgramFiles\LibreHardwareMonitor", $env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
  foreach ($r in $roots) {
    if (-not (Test-Path $r)) { continue }
    $hits = Get-ChildItem -Path $r -Filter 'LibreHardwareMonitor.exe' -Recurse -Depth 4 -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
    foreach ($f in $hits) { if (Test-TrustedExe ([string]$f.FullName)) { return [string]$f.FullName } }
  }
  return $null
}

function Read-Components {
  try { return (Get-Content -Raw -LiteralPath $ComponentsFile | ConvertFrom-Json) } catch { return [pscustomobject]@{ lhm = $false; pawnio = $false; lhmPath = '' } }
}
function Save-Components($c) {
  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
  [IO.File]::WriteAllText($ComponentsFile, ($c | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
}

function Get-Winget {
  $w = Get-Command winget.exe -ErrorAction SilentlyContinue
  if ($w) { return $w.Source }
  $alias = "$env:LOCALAPPDATA\Microsoft\WindowsApps\winget.exe"
  if (Test-Path $alias) { return $alias }
  return $null
}

function Install-WithWinget([string]$id, [string]$scope) {
  $wg = Get-Winget
  if (-not $wg) { Log "winget not available"; return $false }
  $wargs = @('install', '--id', $id, '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
  if ($scope) { $wargs += @('--scope', $scope) }
  Log "winget $($wargs -join ' ')"
  $out = & $wg @wargs 2>&1
  $code = $LASTEXITCODE
  $out | ForEach-Object { Log "  $_" }
  return ($code -eq 0 -or $code -eq -1978335189) # 0 or "already installed"
}

function Get-PawnIOVersion {
  foreach ($view in 'Registry64', 'Registry32') {
    try {
      $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', $view)
      $k = $base.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO')
      if ($k) { $v = $k.GetValue('DisplayVersion'); if ($v) { return [version]$v } }
    } catch {}
  }
  return $null
}

function New-PrivateTemp {
  # Downloads go to a fresh folder that only SYSTEM and Administrators can write, created with that ACL in one
  # step, so no other process can swap the file between the download and its use with admin rights.
  $d = Join-Path $env:SystemRoot ('Temp\hudmon-' + [guid]::NewGuid().ToString('N'))
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($sid in 'S-1-5-18', 'S-1-5-32-544') {
    $id = New-Object System.Security.Principal.SecurityIdentifier($sid)
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($id, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
  }
  try { [void][System.IO.Directory]::CreateDirectory($d, $acl) }  # Windows PowerShell 5.1 (.NET Framework)
  catch { New-Item -ItemType Directory -Path $d -Force | Out-Null; Set-Acl -Path $d -AclObject $acl }
  return $d
}

function Install-LHM {
  $exe = Select-Exe (Find-LHM)
  if ($exe) { Log "LibreHardwareMonitor found: $exe"; return $exe }
  $script:InstalledLHM = $true
  Log "LibreHardwareMonitor not found - installing"
  if (Install-WithWinget 'LibreHardwareMonitor.LibreHardwareMonitor' 'machine') { $exe = Select-Exe (Find-LHM) }
  if (-not $exe) {
    $dest = "$env:ProgramFiles\LibreHardwareMonitor"
    $tmp = $null
    try {
      $tmp = New-PrivateTemp
      $zip = Join-Path $tmp 'LibreHardwareMonitor.zip'
      Log "downloading the official release from GitHub"
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
      Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/latest/download/LibreHardwareMonitor.zip' -OutFile $zip
      New-Item -ItemType Directory -Force -Path $dest | Out-Null
      Expand-Archive -Path $zip -DestinationPath $dest -Force
      $exe = Select-Exe (Find-LHM)
    } catch { Log "download failed: $($_.Exception.Message)" }
    finally { if ($tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue } }
  }
  if ($exe -and -not (Test-TrustedExe $exe)) { $exe = $null }
  if ($exe) { Log "LibreHardwareMonitor installed: $exe" } else { Log "ERROR: could not install LibreHardwareMonitor"; $script:InstalledLHM = $false }
  return $exe
}

function Install-PawnIO {
  $v = Get-PawnIOVersion
  if ($v -and $v -ge [version]'2.0') { Log "PawnIO $v already installed"; return }
  Log "installing PawnIO driver"
  $script:InstalledPawnIO = $true
  if (-not (Install-WithWinget 'namazso.PawnIO' $null) -or -not (Get-PawnIOVersion)) {
    $tmp = $null
    try {
      $tmp = New-PrivateTemp
      $setup = Join-Path $tmp 'PawnIO_setup.exe'
      Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/namazso/PawnIO.Setup/releases/latest/download/PawnIO_setup.exe' -OutFile $setup
      $sig = Get-AuthenticodeSignature -FilePath $setup
      if ($sig.Status -ne 'Valid') { throw "the downloaded installer is not validly signed ($($sig.Status))" }
      Log "PawnIO installer signed by: $($sig.SignerCertificate.Subject)"
      Start-Process -FilePath $setup -ArgumentList '-install', '-silent' -Wait
    } catch { Log "PawnIO download failed: $($_.Exception.Message)" }
    finally { if ($tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue } }
  }
  $v = Get-PawnIOVersion
  if ($v) { Log "PawnIO $v installed" } else { Log "WARNING: PawnIO not installed - LibreHardwareMonitor will ask on its first start"; $script:InstalledPawnIO = $false }
}

function New-Secret {
  $b = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return ([Convert]::ToBase64String($b) -replace '[+/=]', '')
}
function Get-Sha256Hex([string]$s) {
  $h = [Security.Cryptography.SHA256]::Create()
  return (($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($s)) | ForEach-Object { $_.ToString('x2') }) -join '')
}
# The password for HUD Monitor, readable only by SYSTEM, Administrators and the desktop user.
function Save-AuthFile([string]$pass) {
  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
  $json = ConvertTo-Json -Compress -InputObject ([ordered]@{ user = $AuthUser; password = $pass; url = "http://127.0.0.1:$Port/data.json" })
  [IO.File]::WriteAllText($AuthFile, $json, (New-Object Text.UTF8Encoding $false))
  $acl = New-Object Security.AccessControl.FileSecurity
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($id in 'S-1-5-18', 'S-1-5-32-544') {
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $id), 'FullControl', 'Allow')))
  }
  try { $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($DesktopUser, 'Read', 'Allow'))) } catch { Log "WARNING: could not grant $DesktopUser read access: $($_.Exception.Message)" }
  Set-Acl -LiteralPath $AuthFile -AclObject $acl
  Log "password for HUD Monitor stored in $AuthFile (readable by $DesktopUser and administrators)"
}

function Set-Firewall {
  try {
    Get-NetFirewallRule -DisplayName $FirewallRule -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName $FirewallRule -Description 'Added by HUD Monitor. LibreHardwareMonitor''s web server is only for programs on this PC.' -Direction Inbound -Protocol TCP -LocalPort $Port -Action Block -Profile Any -ErrorAction Stop | Out-Null
    Log "firewall: port $Port blocked from the network (this PC can still connect)"
  } catch { Log "WARNING: firewall rule not added: $($_.Exception.Message)" }
}

function Set-LHMConfig([string]$exe) {
  $cfg = [IO.Path]::ChangeExtension($exe, '.config')
  $doc = New-Object Xml.XmlDocument
  if (Test-Path $cfg) { try { $doc.Load($cfg) } catch { $doc = New-Object Xml.XmlDocument } }
  if (-not $doc.DocumentElement) {
    $doc.AppendChild($doc.CreateXmlDeclaration('1.0', 'utf-8', $null)) | Out-Null
    $doc.AppendChild($doc.CreateElement('configuration')) | Out-Null
  }
  $app = $doc.DocumentElement.SelectSingleNode('appSettings')
  if (-not $app) { $app = $doc.DocumentElement.AppendChild($doc.CreateElement('appSettings')) }
  $pass = New-Secret
  $want = [ordered]@{
    'runWebServerMenuItem'   = 'true'
    'listenerIp'             = '127.0.0.1'   # this PC only; without it the server listens on every network
    'listenerPort'           = "$Port"
    'authenticationEnabled'  = 'true'
    'authenticationUserName' = $AuthUser
    'authenticationPassword' = (Get-Sha256Hex $pass)   # LibreHardwareMonitor stores the SHA-256
    'startMinMenuItem'       = 'true'
    'minTrayMenuItem'        = 'true'
    'minCloseMenuItem'       = 'true'
  }
  foreach ($k in $want.Keys) {
    $node = $app.SelectSingleNode("add[@key='$k']")
    if (-not $node) { $node = $app.AppendChild($doc.CreateElement('add')); $node.SetAttribute('key', $k) }
    $node.SetAttribute('value', $want[$k])
  }
  $doc.Save([string]$cfg)
  Save-AuthFile $pass
  Log "configured web server (127.0.0.1:$Port, password on) + tray start in $cfg"
}

function Register-SensorTask([string]$exe) {
  $user = $DesktopUser
  $action = New-ScheduledTaskAction -Execute $exe -WorkingDirectory (Split-Path $exe)
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Starts LibreHardwareMonitor for HUD Monitor (CPU temperature, power).' -Force -ErrorAction Stop | Out-Null
  if (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) { throw "task was not created" }
  Log "scheduled task '$TaskName' registered for $user"
}

function Wait-WebServer {
  for ($i = 0; $i -lt 30; $i++) {
    try {
      $a = Get-Content -Raw -LiteralPath $AuthFile | ConvertFrom-Json
      $h = @{ Authorization = 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$($a.user):$($a.password)")) }
      $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/data.json" -Headers $h -TimeoutSec 2
      if ($r.StatusCode -eq 200) { Log "LibreHardwareMonitor web server is answering on port 8085"; return $true }
    } catch {}
    Start-Sleep -Seconds 1
  }
  Log "WARNING: web server not answering yet (it may still be starting)"
  return $false
}

Log "=== setup-sensors $Mode ==="
switch ($Mode) {
  'uninstall' {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Get-NetFirewallRule -DisplayName $FirewallRule -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $AuthFile -Force -ErrorAction SilentlyContinue
    Log "scheduled task, firewall rule and password removed"
    $c = Read-Components
    if ($RemoveComponents) {
      if ($c.lhm) {
        Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        $wg = Get-Winget
        if ($wg) { & $wg uninstall --id LibreHardwareMonitor.LibreHardwareMonitor -e --silent --disable-interactivity 2>&1 | ForEach-Object { Log "  $_" } }
        if (Test-Path "$env:ProgramFiles\LibreHardwareMonitor") { Remove-Item -Recurse -Force "$env:ProgramFiles\LibreHardwareMonitor" -ErrorAction SilentlyContinue }
        Log "LibreHardwareMonitor removed"
      }
      if ($c.pawnio) {
        $wg = Get-Winget
        if ($wg) { & $wg uninstall --id namazso.PawnIO -e --silent --disable-interactivity 2>&1 | ForEach-Object { Log "  $_" } }
        if (Get-PawnIOVersion) {
          try {
            $u = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO' -ErrorAction Stop).UninstallString
            if ($u) { Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "$u -silent" -Wait -WindowStyle Hidden }
          } catch {}
        }
        if (Get-PawnIOVersion) { Log "WARNING: PawnIO is still installed; remove it in Windows Settings > Apps" } else { Log "PawnIO driver removed" }
      }
      Remove-Item -LiteralPath $ComponentsFile -Force -ErrorAction SilentlyContinue
    } elseif ($c.lhm -or $c.pawnio) {
      Log "LibreHardwareMonitor / PawnIO were kept (remove them in Windows Settings > Apps if you don't need them)"
    }
  }
  'start' {
    Start-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  }
  default {
    if (-not (Test-Admin)) { Log "ERROR: run as administrator"; exit 2 }
    Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800
    $script:InstalledLHM = $false
    $script:InstalledPawnIO = $false
    $exe = Select-Exe (Install-LHM)
    if (-not $exe) { Log "ERROR: LibreHardwareMonitor.exe not found"; exit 3 }
    if ($Driver) { Install-PawnIO } else { Log "PawnIO driver not requested (CPU temperature and voltages stay unavailable)" }
    $c = Read-Components
    $c = [pscustomobject]@{ lhm = ([bool]$c.lhm -or $script:InstalledLHM); pawnio = ([bool]$c.pawnio -or $script:InstalledPawnIO); lhmPath = $exe }
    Save-Components $c
    Set-Firewall
    try { Set-LHMConfig $exe } catch { Log "ERROR writing config: $($_.Exception.Message)" }
    try { Register-SensorTask $exe } catch { Log "ERROR registering task: $($_.Exception.Message)"; exit 4 }
    Start-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not (Wait-WebServer)) {
      # fall back to starting it directly (still elevated here)
      Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe) -WindowStyle Minimized
      Wait-WebServer | Out-Null
    }
    Log "done"
  }
}
if ($Pause) { [Console]::Out.WriteLine(''); Read-Host 'Finished - press Enter to close' | Out-Null }
exit 0
