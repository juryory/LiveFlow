!macro LiveFlowOfferCEP
  Push $0
  IfSilent lf_cep_done
  ClearErrors
  ReadRegStr $0 HKCU "Software\Adobe\CSXS.12" "PlayerDebugMode"
  IfErrors lf_cep_offer
  StrCmp $0 "1" lf_cep_done
  lf_cep_offer:
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "是否为当前 Windows 用户开启 CEP 12 调试模式？$\r$\n$\r$\nPR 25.x 加载未签名的 LiveFlow 字幕助手需要此设置。开启后，其他未签名的 CEP 12 扩展也能加载，请只使用可信扩展。$\r$\n$\r$\n选择「是」后请重启 PR。选择「否」会保留原设置，LiveFlow 主程序仍可使用。" /SD IDNO IDYES lf_cep_enable
  Goto lf_cep_done
  lf_cep_enable:
  ClearErrors
  WriteRegStr HKCU "Software\Adobe\CSXS.12" "PlayerDebugMode" "1"
  IfErrors lf_cep_failed
  ReadRegStr $0 HKCU "Software\Adobe\CSXS.12" "PlayerDebugMode"
  IfErrors lf_cep_failed
  StrCmp $0 "1" lf_cep_done
  lf_cep_failed:
  MessageBox MB_OK|MB_ICONEXCLAMATION "未能确认 CEP 12 调试模式已开启。LiveFlow 将继续安装。请退出 PR 后运行压缩包「工具」目录中的 LiveFlow-PR-Fix-v2.cmd。" /SD IDOK
  lf_cep_done:
  ClearErrors
  Pop $0
!macroend

!macro LiveFlowInstallCaptions
  SetShellVarContext current
  Push $0
  StrCpy $0 "$OUTDIR"
  SetOutPath "$APPDATA\Adobe\CEP\extensions\com.liveflow.captions"
  File "${LF_CAPTIONS}\index.html"
  File "${LF_CAPTIONS}\editor.js"
  File "${LF_CAPTIONS}\editor.css"
  File "${LF_CAPTIONS}\engine.cjs"
  File "${LF_CAPTIONS}\host.jsx"
  File "${LF_CAPTIONS}\canvas_asr.py"
  SetOutPath "$APPDATA\Adobe\CEP\extensions\com.liveflow.captions\CSXS"
  File "${LF_CAPTIONS}\CSXS\manifest.xml"
  SetOutPath "$0"
  Pop $0
  IfFileExists "$APPDATA\Adobe\CEP\extensions\com.liveflow.panel\CSXS\manifest.xml" 0 lf_caption_done
  CreateDirectory "$APPDATA\LiveFlow\extension-backups"
  ClearErrors
  Rename "$APPDATA\Adobe\CEP\extensions\com.liveflow.panel" "$APPDATA\LiveFlow\extension-backups\com.liveflow.panel"
  IfErrors 0 lf_caption_done
  MessageBox MB_OK "旧版 LiveFlow 助手未能移出，请关闭 PR 后检查扩展目录。" /SD IDOK
  lf_caption_done:
  !insertmacro LiveFlowOfferCEP
!macroend
