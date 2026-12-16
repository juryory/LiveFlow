param([string]$SequenceFolder)
$ErrorActionPreference='Stop'
$src=Join-Path $PSScriptRoot 'com.liveflow.panel'
$target=Join-Path $env:APPDATA 'Adobe\CEP\extensions\com.liveflow.panel'
$manifest=[xml](Get-Content -LiteralPath (Join-Path $src 'CSXS/manifest.xml') -Raw -Encoding UTF8)
if ($manifest.ExtensionManifest.ExtensionBundleId -ne 'com.liveflow.panel') {throw 'Invalid manifest'}
if ((Get-ItemProperty -Path 'HKCU:\Software\Adobe\CSXS.12' -Name PlayerDebugMode -ErrorAction SilentlyContinue).PlayerDebugMode -ne '1') {
 throw 'This unsigned test panel requires a CEP 12 development environment.'
}
New-Item -Path $target -ItemType Directory -Force | Out-Null
foreach ($file in @('index.html','panel.js','project.js','panel.css','CSXS/manifest.xml','host/liveflow.jsx')){
 $from=Join-Path $src $file
 $to=Join-Path $target $file
 New-Item -Path (Split-Path $to) -ItemType Directory -Force | Out-Null
 Copy-Item -LiteralPath $from -Destination $to -Force
 if((Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $to).Hash){throw $file}
}
if($SequenceFolder){
 $dir=(Resolve-Path -LiteralPath $SequenceFolder).Path
 if(!(Test-Path -LiteralPath (Join-Path $dir 'All.xml'))){throw 'Missing All.xml'}
 [IO.File]::WriteAllText((Join-Path $target 'directory.txt'),$dir,[Text.UTF8Encoding]::new($false))
}
Write-Output "LiveFlow 0.3.0 installed at $target"
