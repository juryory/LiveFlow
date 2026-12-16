$ErrorActionPreference='Stop'
$src=Join-Path $PSScriptRoot 'com.liveflow.captions'
$target=Join-Path $env:APPDATA 'Adobe\CEP\extensions\com.liveflow.captions'
if((Get-ItemProperty -Path 'HKCU:\Software\Adobe\CSXS.12' -Name PlayerDebugMode -ErrorAction SilentlyContinue).PlayerDebugMode -ne '1'){throw 'CEP 12 debug mode is required'}
$manifest=[xml](Get-Content -LiteralPath (Join-Path $src 'CSXS/manifest.xml') -Raw -Encoding UTF8)
if ($manifest.ExtensionManifest.ExtensionBundleId -ne 'com.liveflow.captions'){throw 'Invalid extension ID'}
New-Item -Path (Join-Path $target 'CSXS') -ItemType Directory -Force | Out-Null
foreach($name in @('index.html','editor.js','editor.css','host.jsx','engine.cjs','canvas_asr.py','CSXS/manifest.xml')){
 $from=Join-Path $src $name
 $to=Join-Path $target $name
 Copy-Item -LiteralPath $from -Destination $to -Force
 if((Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $to).Hash){throw $name}
}
Write-Output "LiveFlow Captions installed at $target"
