# NSIS cannot embed the multi-gigabyte model. Keep large files alongside setup.
from pathlib import Path
import json, sys, zipfile, shutil
root = Path(__file__).resolve().parents[1]
runtime = root/'output/runtime105'
version = json.loads((root/'package.json').read_text(encoding='utf8'))['version']
release = root/'release/large-v2'
if '--lan-build' in sys.argv:
    release = root/'release/lan-112'
name = 'LiveFlow-Large-v2-'+version+'-x64'
payload = [runtime/'whisper-large-v2/model.bin']
for pattern in ('cu*.dll','nv*.dll'):
    payload.extend(sorted((runtime/'python').glob(pattern)))
if len(payload)!=15 or not all(item.is_file() for item in payload):
    sys.exit('Incomplete CUDA or Whisper environment')
if '--prepare' in sys.argv:
    check = [f'!define LF_CAPTIONS "{root / "premiere/com.liveflow.captions"}"',
             f'!include "{root / "desktop/captions.nsh"}"', '!macro customInit']
    install = ['!macro customInstall']
    for item in payload:
        src = '$EXEDIR\\Runtime\\'+item.name
        dst = '$INSTDIR\\resources\\runtime\\'+item.parent.name
        check.extend([f'  IfFileExists "{src}" +3 0',
                      '  MessageBox MB_OK|MB_ICONSTOP "请完整解压安装包，保留同目录的 Runtime 文件夹后重试。" /SD IDOK',
                      '  Abort'])
        install.extend([f'  CreateDirectory "{dst}"','  ClearErrors',
                        f'  CopyFiles /SILENT "{src}" "{dst}"','  IfErrors 0 +3',
                        '  MessageBox MB_OK|MB_ICONSTOP "运行库或模型复制失败，请检查磁盘空间并重新安装。" /SD IDOK',
                        '  Abort'])
    install.append('  !insertmacro LiveFlowInstallCaptions')
    (root/'output/runtime-install.nsh').write_text('\n'.join(check+['!macroend']+install+['!macroend','']),encoding='utf-8-sig')
else:
    installer = release/(name+'.exe')
    unpacked = release/'win-unpacked/resources/runtime'
    with zipfile.ZipFile(release/(name+'.zip'),'w',allowZip64=True) as archive:
        archive.write(installer,installer.name)
        archive.write(root/'README.md','README.md')
        tool='LiveFlow-PR-Fix-v2.cmd'
        archive.writestr('工具/'+tool,(root/'premiere'/tool).read_text(encoding='utf8').replace('\n','\r\n').encode('utf8'))
        workflow = 'LiveFlow-智能短视频剪辑-腾讯云识别版.workflow.json'
        archive.write(root/'output'/workflow, 'Workflows/'+workflow)
        live = 'LiveFlow-直播基础工作流-图文与智能选片.workflow.json'
        archive.write(root/'output'/live,'Workflows/'+live)
        archive.writestr('智能剪辑使用说明.txt', (
            '请先完整解压。Workflows 是独立附件，清理解压目录前请先保存。\r\n'
            '1. 在系统设置中配置腾讯云 COS、语音识别和大模型，或请管理员导入加密配置包。云服务按实际调用计费。\r\n'
            '2. 在画布导入 Workflows 里的 JSON，拖入横版原片并连接到转码节点。直播基础版生成图文与选片清单，智能短视频版按说话人剪辑。\r\n'
            '3. PR 导出要求 1920×1080、50 fps、48 kHz 双声道原视频。未附带节目专用物料与字体，可选择净画面。\r\n'
            '4. 仅智能短视频版需要审核。审核通过后默认导出含完整原片的 PR 工程包，不渲染 MP4。请预留磁盘空间。\r\n'
            '5. 随安装程序仅安装 LiveFlow 字幕助手，共用 Large-v2 模型。需 Windows Premiere Pro 25.x 和 CEP 12 调试环境，重启 PR 后在「窗口 → 扩展」中打开。\r\n'
        ).encode('utf-8-sig'))
        archive.writestr('安装说明.txt', (
            '完整解压到本机磁盘后，双击同目录安装程序。请保留 Runtime 文件夹。安装完成并验证 PR 字幕助手后可删除解压目录。\r\n'
            '安装时若提示开启 CEP 12 调试模式，请按需选择。开启后当前用户可加载所有未签名 CEP 12 扩展，选择否或静默安装将保留原设置。安装后请重启 PR。\r\n'
            '若 PR 25.x 中点击字幕助手没有反应，请保存工程并完全退出 PR，使用平时运行 PR 的账户双击「工具」目录中的 LiveFlow-PR-Fix-v2.cmd。该工具可为当前用户开启 CEP 12 调试模式，允许所有未签名 CEP 12 扩展加载，请仅使用可信扩展。助手正常时无需运行。\r\n'
            '建议预留 13 GB 空间，使用 NTFS 或 exFAT。GPU 加速需要兼容的 NVIDIA 显卡及驱动。无显卡请选择自动设备和默认精度。'))
        for item in payload:
            archive.write(item,'Runtime/'+item.name)
            shutil.copy2(item,unpacked/item.relative_to(runtime))
    with zipfile.ZipFile(release/(name+'.zip')) as archive:
        if archive.testzip() is not None:
            sys.exit('Corrupt distribution')
