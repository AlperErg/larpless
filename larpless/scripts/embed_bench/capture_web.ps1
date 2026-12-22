# Full-desktop Chrome captures for the win_eval_web bench slice.
# Run from larpless/:
#   powershell -ExecutionPolicy Bypass -File scripts\embed_bench\capture_web.ps1
# Uses a fresh Chrome profile. Saves PNG + sidecar + title txt. Does not print page text.
param(
  [string]$Manifest = "bench\win_eval_web\pages.json",
  [string]$OutDir = "bench\win_eval_web",
  [int]$LoadSeconds = 10,
  [switch]$ResetProfile
)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System.Runtime.InteropServices;
public class DpiAware {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
[void][DpiAware]::SetProcessDPIAware()
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
if (-not (Test-Path $chrome)) { throw "Chrome not found" }
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
if (-not [IO.Path]::IsPathRooted($Manifest)) { $Manifest = Join-Path $root $Manifest }
if (-not [IO.Path]::IsPathRooted($OutDir)) { $OutDir = Join-Path $root $OutDir }
New-Item -ItemType Directory -Force $OutDir | Out-Null
$profile = Join-Path $env:TEMP 'larpless-bench-chrome'
$utf8 = New-Object System.Text.UTF8Encoding $false
$failuresPath = Join-Path $OutDir '_failures.txt'

function Stop-BenchChrome {
  Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" |
    Where-Object { $_.CommandLine -like '*larpless-bench-chrome*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Write-Failure([string]$name, [string]$reason) {
  $line = "$(Get-Date -Format o) $name $reason"
  [IO.File]::AppendAllText($failuresPath, $line + [Environment]::NewLine, $utf8)
  Write-Host "FAIL $name $reason"
}

if ($ResetProfile -and (Test-Path $profile)) {
  Stop-BenchChrome
  Start-Sleep -Milliseconds 800
  Remove-Item -Recurse -Force $profile -ErrorAction SilentlyContinue
}
New-Item -ItemType Directory -Force $profile | Out-Null

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -Namespace LL -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
'@

function Get-ChromeWindow {
  $pids = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" |
    Where-Object { $_.CommandLine -like '*larpless-bench-chrome*' } |
    Select-Object -ExpandProperty ProcessId)
  Get-Process chrome -ErrorAction SilentlyContinue |
    Where-Object { $pids -contains $_.Id -and $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle } |
    Select-Object -First 1
}

function Get-ForegroundTitle {
  $sb = New-Object System.Text.StringBuilder 2048
  [void][LL.Win]::GetWindowText([LL.Win]::GetForegroundWindow(), $sb, $sb.Capacity)
  $sb.ToString()
}

function Get-ForegroundProcessName {
  $procId = [uint32]0
  [void][LL.Win]::GetWindowThreadProcessId([LL.Win]::GetForegroundWindow(), [ref]$procId)
  (Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName
}

function Test-Painted($bmp) {
  $w = $bmp.Width; $h = $bmp.Height
  $vals = New-Object System.Collections.Generic.List[int]
  for ($y = [int]($h * 0.28); $y -lt [int]($h * 0.72); $y += 16) {
    for ($x = [int]($w * 0.22); $x -lt [int]($w * 0.78); $x += 16) {
      $c = $bmp.GetPixel($x, $y)
      $vals.Add([int]$c.R + [int]$c.G + [int]$c.B)
    }
  }
  $avg = ($vals | Measure-Object -Average).Average
  $var = 0.0
  foreach ($v in $vals) { $var += ($v - $avg) * ($v - $avg) }
  return ($var / [Math]::Max($vals.Count, 1)) -gt 120
}

function Focus-Chrome($proc) {
  [LL.Win]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [void][LL.Win]::ShowWindow($proc.MainWindowHandle, 9)
  [void][LL.Win]::SetForegroundWindow($proc.MainWindowHandle)
  [LL.Win]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  $wshell = New-Object -ComObject WScript.Shell
  [void]$wshell.AppActivate($proc.Id)
}

function Invoke-NamedButton($root, [string]$name) {
  $cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::NameProperty, $name)
  $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
  if (-not $el) { return $false }
  try {
    $inv = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    if ($inv) { $inv.Invoke(); return $true }
  } catch {}
  return $false
}

function Dismiss-CookieBanners($proc) {
  if (-not $proc) { return }
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
    if (-not $root) { return }
    $names = @(
      'Reject All', 'Reject all', 'Reject', 'I do not agree', 'Do not agree',
      'Decline', 'Decline all', 'Necessary only', 'Only necessary',
      'Accept All', 'Accept all', 'I agree', 'Agree', 'Got it', 'Allow all',
      'Allow All', 'Accept cookies', 'Accept Cookies', 'Continue', 'OK'
    )
    foreach ($n in $names) {
      if (Invoke-NamedButton $root $n) {
        Start-Sleep -Milliseconds 700
        return
      }
    }
  } catch {}
}

$work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
Write-Host ("desktop {0}x{1} working {2}x{3}" -f $bounds.Width, $bounds.Height, $work.Width, $work.Height)
$pages = Get-Content -Raw -Encoding utf8 $Manifest | ConvertFrom-Json
$i = 0
$failed = 0
foreach ($p in $pages) {
  $i += 1
  $name = "$($p.slug)__$($p.desc)"
  $png = Join-Path $OutDir "$name.png"
  if (Test-Path $png) {
    Write-Host "skip $name"
    continue
  }
  Write-Host "[$i/$($pages.Count)] $name"
  $bmp = $null
  try {
    Start-Process -FilePath $chrome -ArgumentList @(
      "--user-data-dir=$profile",
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-notifications',
      '--disable-gpu',
      '--disable-translate',
      '--disable-features=Translate,TranslateUI',
      '--disable-session-crashed-bubble',
      '--hide-crash-restore-bubble',
      '--lang=en-US',
      '--accept-lang=en-US,en',
      '--remote-debugging-port=9223',
      '--remote-allow-origins=*',
      "--window-position=$($work.X),$($work.Y)",
      "--window-size=$($work.Width),$($work.Height)",
      $p.url
    ) | Out-Null
    $deadline = (Get-Date).AddSeconds([Math]::Max($LoadSeconds, 8))
    $proc = $null
    do {
      Start-Sleep -Milliseconds 500
      $proc = Get-ChromeWindow
    } while (-not $proc -and (Get-Date) -lt $deadline)
    if (-not $proc) { throw "Chrome window not found" }
    Start-Sleep -Seconds 6
    $proc = Get-ChromeWindow
    if (-not $proc) { throw "Chrome window not found after load" }
    Focus-Chrome $proc
    Start-Sleep -Milliseconds 400
    Dismiss-CookieBanners $proc
    $dismiss = Join-Path $PSScriptRoot 'dismiss_overlays.mjs'
    foreach ($n in 1..4) {
      try {
        $outFile = Join-Path $env:TEMP 'larpless-bench-overlay.txt'
        if (Test-Path $outFile) { Remove-Item -Force $outFile -ErrorAction SilentlyContinue }
        $np = Start-Process -FilePath 'node' -ArgumentList @($dismiss, '9223') -NoNewWindow -PassThru -RedirectStandardOutput $outFile -RedirectStandardError (Join-Path $env:TEMP 'larpless-bench-overlay.err')
        if (-not $np.WaitForExit(20000)) {
          Stop-Process -Id $np.Id -Force -ErrorAction SilentlyContinue
          $st = 'timeout'
        } else {
          $st = $null
          if (Test-Path $outFile) { $st = (Get-Content -Path $outFile -ErrorAction SilentlyContinue | Select-Object -Last 1) }
        }
        if ($st) { Write-Host "overlay $st" }
        if ($st -eq 'youtube-consent') { Start-Sleep -Seconds 3 }
      } catch {}
      Start-Sleep -Milliseconds 800
    }
    Start-Sleep -Milliseconds 500
    $proc = Get-ChromeWindow
    Focus-Chrome $proc
    Start-Sleep -Milliseconds 600
    if ((Get-ForegroundProcessName) -ne 'chrome') {
      Focus-Chrome $proc
      Start-Sleep -Milliseconds 600
    }
    if ((Get-ForegroundProcessName) -ne 'chrome') {
      throw "Chrome was not in front (foreground: $(Get-ForegroundProcessName) / $(Get-ForegroundTitle))"
    }
    $titleNow = Get-ForegroundTitle
    if ($titleNow -match 'restaurar|Restore pages|Restore') {
      [LL.Win]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero)
      [LL.Win]::keybd_event(0x1B, 0, 2, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 400
      Focus-Chrome (Get-ChromeWindow)
      Start-Sleep -Milliseconds 400
    }
    $proc = Get-ChromeWindow
    [LL.Win]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero)
    [LL.Win]::keybd_event(0x1B, 0, 2, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 200
    [void][LL.Win]::ShowWindow($proc.MainWindowHandle, 9)
    [void][LL.Win]::SetWindowPos($proc.MainWindowHandle, [IntPtr]::Zero, $work.X, $work.Y, $work.Width, $work.Height, 0x0040)
    Start-Sleep -Milliseconds 300
    $wr = New-Object LL.Win+RECT
    [void][LL.Win]::GetWindowRect($proc.MainWindowHandle, [ref]$wr)
    Write-Host ("rect {0},{1},{2},{3} zoom={4}" -f $wr.Left, $wr.Top, $wr.Right, $wr.Bottom, [LL.Win]::IsZoomed($proc.MainWindowHandle))
    if ((Get-ForegroundProcessName) -ne 'chrome') {
      Focus-Chrome $proc
      Start-Sleep -Milliseconds 400
    }
    if ((Get-ForegroundProcessName) -ne 'chrome') {
      throw "Chrome was not in front before capture (foreground: $(Get-ForegroundProcessName) / $(Get-ForegroundTitle))"
    }
    $title = Get-ForegroundTitle
    $painted = $false
    for ($try = 1; $try -le 4; $try++) {
      if ($bmp) { $bmp.Dispose(); $bmp = $null }
      $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
      $g.Dispose()
      if (Test-Painted $bmp) { $painted = $true; break }
      Start-Sleep -Seconds 3
      Focus-Chrome (Get-ChromeWindow)
    }
    if ((Get-ForegroundProcessName) -ne 'chrome') {
      throw "Chrome lost foreground during capture (foreground: $(Get-ForegroundProcessName) / $(Get-ForegroundTitle))"
    }
    if (-not $painted) { throw "Page did not paint" }
    if ($bmp.Width -ne 1920 -or $bmp.Height -ne 1200) {
      throw "Capture was $($bmp.Width)x$($bmp.Height), expected 1920x1200"
    }
    [IO.File]::WriteAllText((Join-Path $OutDir "$name.txt"), "ProcessName     : chrome`r`nMainWindowTitle : $title", $utf8)
    $bmp.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose(); $bmp = $null
    $side = @{ kind = $p.kind; windowTitle = $title; source = 'agent-web'; url = $p.url }
    [IO.File]::WriteAllText((Join-Path $OutDir "$name.json"), ($side | ConvertTo-Json -Compress), $utf8)
  } catch {
    if ($bmp) { $bmp.Dispose(); $bmp = $null }
    if (Test-Path $png) { Remove-Item -Force $png -ErrorAction SilentlyContinue }
    $sidePath = Join-Path $OutDir "$name.json"
    $txtPath = Join-Path $OutDir "$name.txt"
    if (Test-Path $sidePath) { Remove-Item -Force $sidePath -ErrorAction SilentlyContinue }
    if (Test-Path $txtPath) { Remove-Item -Force $txtPath -ErrorAction SilentlyContinue }
    Write-Failure $name $_.Exception.Message
    $failed += 1
  } finally {
    Stop-BenchChrome
    Start-Sleep -Milliseconds 500
  }
}
Write-Host "done $($pages.Count) pages, $failed failed -> $OutDir"
