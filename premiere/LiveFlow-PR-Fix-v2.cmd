@echo off
setlocal
set "LF_TOOL=%~f0"
set "LF_LOG=%TEMP%\LiveFlow-PR-Fix-v2.log"
echo LiveFlow PR - Checking Premiere and CEP 12...
echo Log: "%LF_LOG%"
powershell.exe -NoProfile -STA -Command "$ErrorActionPreference='Stop'; $src=[IO.File]::ReadAllText($env:LF_TOOL); & ([scriptblock]::Create(($src -split '(?m)^#BEGIN_PS',2)[1]))" > "%LF_LOG%" 2>&1
if errorlevel 1 goto failed
type "%LF_LOG%"
goto finish
:failed
type "%LF_LOG%"
echo Unable to finish. Please send a screenshot of this window.
start "" notepad.exe "%LF_LOG%"
:finish
echo You can now close this window.
pause
exit /b
#BEGIN_PS
Add-Type -AssemblyName System.Windows.Forms
function Show-Result($text) {
  Write-Output $text
  [void][Windows.Forms.MessageBox]::Show($text,'LiveFlow PR 诊断','OK','Information')
}
$key='HKCU:\Software\Adobe\CSXS.12'
$marker='LiveFlowAddedDebug112'
$running=Get-Process -Name 'Adobe Premiere Pro' -ErrorAction SilentlyContinue
$entry=Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
$state=$entry.PlayerDebugMode
Write-Output ("PR running: "+[bool]$running+" / PlayerDebugMode: "+$state)
if ($running) {
  Show-Result '检测到 Premiere Pro 仍在运行。请先保存项目，退出 PR，等待进程结束后再双击本工具。本次没有修改设置。'
  return
}
if (!(Test-Path -LiteralPath "$env:APPDATA\Adobe\CEP\extensions\com.liveflow.captions\CSXS\manifest.xml")) {
  Show-Result '当前 Windows 用户下未找到字幕助手。请使用运行 PR 的账户操作。'
  return
}
if ($null -ne $state) {
  if ($state -is [string] -and $state -eq '1') {
    Show-Result 'CEP 12 调试模式已开启，无需重复修复。请启动 PR 测试字幕助手。若仍无反应，请在点击助手后运行日志诊断工具。'
  } else { Show-Result "检测到已有设置 PlayerDebugMode = $state。未覆盖，请截图反馈。" }
  return
}
$answer=[Windows.Forms.MessageBox]::Show('尚未开启 CEP 12 调试模式。开启后，当前用户可加载所有未签名的 CEP 12 扩展。只应使用可信扩展。是否开启？','LiveFlow 字幕助手','YesNo','Warning','Button2')
if ($answer -ne 'Yes') {Show-Result '已取消，没有修改设置。'; return}
if (!(Test-Path $key)) {New-Item $key -Force | Out-Null}
New-ItemProperty $key -Name PlayerDebugMode -PropertyType String -Value '1' | Out-Null
New-ItemProperty $key -Name $marker -PropertyType String -Value '1' -Force | Out-Null
if ((Get-ItemPropertyValue $key PlayerDebugMode) -ne '1') { throw 'CEP verification failed' }
Show-Result '已开启并验证 CEP 12 调试模式。请重新启动 PR，打开「窗口 → 扩展 → LiveFlow 字幕助手」。'
