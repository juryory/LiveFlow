Unicode true
RequestExecutionLevel user
Name "LiveFlow 1.0.7"
OutFile "..\release\large-v2\LiveFlow-Update-1.0.6-to-1.0.7-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\LiveFlow"
ShowInstDetails nevershow
!include "MUI2.nsh"
!define MUI_DIRECTORYPAGE_TEXT_TOP "请先退出 LiveFlow，选择 1.0.6 Large-v2 版所在目录。本次只更新程序，保留模型、运行库和个人配置。"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function FailUpdate
  MessageBox MB_OK|MB_ICONSTOP "$0" /SD IDOK
  SetErrorLevel 2
  Abort
FunctionEnd

Section
  StrCpy $0 "请选择已安装的 LiveFlow 1.0.6 Large-v2 目录。环境缺失时请使用完整安装包。"
  IfFileExists "$INSTDIR\LiveFlow.exe" 0 reject
  IfFileExists "$INSTDIR\resources\runtime\whisper-large-v2\model.bin" 0 reject
  IfFileExists "$INSTDIR\resources\runtime\python\python.exe" 0 reject
  IfFileExists "$INSTDIR\resources\runtime\ffmpeg.exe" 0 reject
  IfFileExists "$INSTDIR\resources\runtime\ffprobe.exe" 0 reject
  IfFileExists "$INSTDIR\resources\runtime\python\cublas64_12.dll" 0 reject
  IfFileExists "$INSTDIR\resources\runtime\python\cublasLt64_12.dll" 0 reject
  IfFileExists "$INSTDIR\resources\runtime\python\cudnn64_9.dll" 0 reject
  IfFileExists "$INSTDIR\resources\app\desktop\main.cjs" 0 reject
  IfFileExists "$INSTDIR\resources\app\node_modules\sql.js\dist\sql-wasm.wasm" 0 reject
  FileOpen $1 "$INSTDIR\resources\app\package.json" r
  IfErrors reject
  FileRead $1 $2
  FileRead $1 $2
  FileRead $1 $3
  FileClose $1
  StrCpy $2 $2 21
  StrCpy $3 $3 21
  StrCmp $2 '  "name": "liveflow",' 0 reject
  StrCmp $3 '  "version": "1.0.6",' 0 reject
  StrCpy $0 "请先退出正在运行的 LiveFlow 后重试。"
  nsExec::ExecToStack '"$SYSDIR\tasklist.exe" /FI "IMAGENAME eq LiveFlow.exe" /FO CSV /NH'
  Pop $1
  Pop $2
  StrCmp $1 0 0 reject
  StrCpy $2 $2 14
  StrCmp $2 '"LiveFlow.exe"' reject
  StrCpy $0 "已有升级暂存或备份目录。请检查 resources 下的 app-1.0.6 和 app-1.0.7.new。"
  IfFileExists "$INSTDIR\resources\app-1.0.6\*.*" reject
  IfFileExists "$INSTDIR\resources\app-1.0.7.new\*.*" reject
  StrCpy $0 "升级失败，请检查磁盘空间和写入权限。"
  ClearErrors
  SetOutPath "$INSTDIR\resources\app-1.0.7.new"
  File /r /x node_modules "..\release\large-v2\win-unpacked\resources\app\*.*"
  IfErrors reject
  SetOutPath "$INSTDIR\resources"
  IfFileExists "$OUTDIR\app-1.0.7.new\desktop\main.cjs" 0 reject
  IfFileExists "$OUTDIR\app-1.0.7.new\web\dist\index.html" 0 reject
  IfFileExists "$OUTDIR\app-1.0.7.new\script\roughcut_canvas.py" 0 reject
  ClearErrors
  Rename "$OUTDIR\app" "$OUTDIR\app-1.0.6"
  IfErrors reject
  Rename "$OUTDIR\app-1.0.6\node_modules" "$OUTDIR\app-1.0.7.new\node_modules"
  IfErrors rollback
  Rename "$OUTDIR\app-1.0.7.new" "$OUTDIR\app"
  IfErrors 0 done
  Rename "$OUTDIR\app-1.0.7.new\node_modules" "$OUTDIR\app-1.0.6\node_modules"
rollback:
  Rename "$OUTDIR\app-1.0.6" "$OUTDIR\app"
reject:
  Call FailUpdate
done:
  SetErrorLevel 0
SectionEnd
