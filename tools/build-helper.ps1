param(
  [string]$PackageRoot = '',
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
if (-not $PackageRoot) { $PackageRoot = Split-Path -Parent $PSScriptRoot }
$helperDir = Join-Path $PackageRoot 'helper'
$packageRoot = $PackageRoot
$outDir = Join-Path $packageRoot 'helper\bin'
$outExe = Join-Path $outDir 'dsh-toast-helper.exe'

$dotnet = (Get-Command dotnet -ErrorAction SilentlyContinue).Source
if (-not $dotnet) { throw 'dotnet is required to run the Roslyn compiler' }
$csc = Get-ChildItem (Join-Path (Split-Path -Parent $dotnet) 'sdk') -Directory -ErrorAction SilentlyContinue |
  Sort-Object Name -Descending |
  ForEach-Object { Join-Path $_.FullName 'Roslyn\bincore\csc.dll' } |
  Where-Object { Test-Path $_ } |
  Select-Object -First 1
if (-not $csc) { throw 'Roslyn csc.dll not found under the dotnet SDKs' }

$fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$facades = @(
  (Get-ChildItem (Join-Path $env:WINDIR 'Microsoft.NET\assembly\GAC_MSIL\System.Runtime') -Recurse -Filter 'System.Runtime.dll' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName),
  (Get-ChildItem (Join-Path $env:WINDIR 'Microsoft.NET\assembly\GAC_MSIL\System.Runtime.InteropServices.WindowsRuntime') -Recurse -Filter 'System.Runtime.InteropServices.WindowsRuntime.dll' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName)
)
$kitsRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\UnionMetadata'
$winmd = Get-ChildItem $kitsRoot -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '^\d+\.' } |
  Sort-Object Name -Descending |
  ForEach-Object { Join-Path $_.FullName 'Windows.winmd' } |
  Where-Object { Test-Path $_ } |
  Select-Object -First 1
if (-not $winmd) { throw 'Windows.winmd was not found under Windows Kits\10\UnionMetadata' }

$refs = @(
  (Join-Path $fx 'mscorlib.dll'),
  (Join-Path $fx 'System.dll'),
  (Join-Path $fx 'System.Core.dll'),
  (Join-Path $fx 'System.Runtime.WindowsRuntime.dll'),
  (Join-Path $fx 'System.Web.Extensions.dll'),
  $facades[0],
  $facades[1],
  $winmd
)
foreach ($ref in $refs) {
  if (-not $ref -or -not (Test-Path $ref)) { throw "required reference not found: $ref" }
}

$sources = Get-ChildItem (Join-Path $helperDir '*.cs') | ForEach-Object { $_.FullName }
New-Item -ItemType Directory -Force $outDir | Out-Null
$compilerArgs = @(
  $csc,
  '-nologo',
  '-target:winexe',
  '-optimize+',
  "-out:$outExe",
  '-langversion:latest',
  '-nullable:enable'
)
foreach ($ref in $refs) { $compilerArgs += "-r:$ref" }
$compilerArgs += $sources

$previous = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$output = & $dotnet @compilerArgs 2>&1
$code = $LASTEXITCODE
$ErrorActionPreference = $previous
if (-not $Quiet -and $output) { $output | ForEach-Object { Write-Host $_ } }
if ($code -ne 0) { throw "helper build failed with exit code $code" }
Write-Host "built $outExe"
