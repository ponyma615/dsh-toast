param([int]$Seconds = 120, [switch]$SuppressWhenForeground)
$ErrorActionPreference = 'Stop'
$exe = Join-Path $env:LOCALAPPDATA 'dsh-toast\bin\dsh-toast-helper.exe'
$log = Join-Path $env:TEMP 'dsh-toast-s1.log'
Set-Content -Path $log -Value '' -Encoding UTF8

function Write-Log([string]$text) {
  Add-Content -Path $log -Value $text -Encoding UTF8
  Write-Output $text
}

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $exe
$psi.Arguments = '--aumid Local.DshToast'
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $false
$psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$proc = New-Object System.Diagnostics.Process
$proc.StartInfo = $psi
[void]$proc.Start()

$id = [guid]::NewGuid().ToString('N').Substring(0, 16)
$outTask = $proc.StandardOutput.ReadLineAsync()
$deadline = (Get-Date).AddSeconds($Seconds)
$activated = $false
$shown = $false
$finishedEarly = $false

while ((Get-Date) -lt $deadline -and -not $finishedEarly) {
  if ($outTask.Wait(150)) {
    $line = $outTask.Result
    if ($null -eq $line) { break }
    Write-Log "[out] $line"
    try { $m = $line | ConvertFrom-Json } catch { $m = $null }
    if ($m -and $m.type -eq 'ready') {
      Write-Log "READY pid=$($m.pid) aumid=$($m.aumid) setting=$($m.setting)"
      $toast = @{
        v = 1
        type = 'show'
        id = $id
        toast = @{
          kind = 'completion'
          tag = $id
          group = 'dshwt'
          title = 'DSH toast probe'
          body = 'Type a reply, then click Reply. This checks native toast input and activation.'
          input = @{ id = 'reply'; placeholder = 'Reply to DSH' }
          buttons = @(@{ id = 'reply'; label = 'Reply'; inputId = 'reply' })
          suppressWhenForeground = [bool]$SuppressWhenForeground
        }
      }
      $json = $toast | ConvertTo-Json -Depth 8 -Compress
      $proc.StandardInput.WriteLine($json)
      $proc.StandardInput.Flush()
      Write-Log "SHOW sent id=$id"
    }
    if ($m -and $m.type -eq 'shown') { $shown = $true; Write-Log "SHOWN id=$($m.id)" }
    if ($m -and $m.type -eq 'suppressed') { Write-Log "SUPPRESSED id=$($m.id)"; $finishedEarly = $true }
    if ($SuppressWhenForeground -and $m -and $m.type -eq 'shown') { $finishedEarly = $true }
    if ($m -and $m.type -eq 'activated') {
      $activated = $true
      Write-Log "ACTIVATED action=$($m.action) input=$($m.input)"
    }
    if ($m -and $m.type -eq 'dismissed') { Write-Log "DISMISSED reason=$($m.reason)" }
    $outTask = $proc.StandardOutput.ReadLineAsync()
  }
  if ($activated) { break }
}

Write-Log "RESULT shown=$shown activated=$activated"
try {
  $proc.StandardInput.WriteLine('{"v":1,"type":"clear"}')
  $proc.StandardInput.Close()
} catch {}
if (-not $proc.WaitForExit(3000)) { try { $proc.Kill() } catch {} }
Write-Log "EXIT code=$($proc.ExitCode)"
