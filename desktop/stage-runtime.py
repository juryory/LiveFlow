# Stage only the offline speech and media runtime.
from pathlib import Path
import shutil, hashlib, subprocess, sys

root = Path(__file__).resolve().parents[1]
tools = root/'data/tools'
out = root/'output/runtime105'
py = out/'python'
source = tools/'python/cpython-3.11.16-windows-x86_64-none'
ignore = shutil.ignore_patterns('__pycache__','*.pyc','test','tests','site-packages','*.pth','_virtualenv*','liveflow_cuda*','nvidia*','direct_url.json')
if not py.exists():
    for folder in ['Lib','DLLs']:
        shutil.copytree(source/folder,py/folder,ignore=ignore)
    for name in ['python.exe','python311.dll','python3.dll','vcruntime140.dll','vcruntime140_1.dll','LICENSE.txt']:
        shutil.copy2(source/name,py/name)
    shutil.copytree(tools/'asr-venv/Lib/site-packages',py/'Lib/site-packages',ignore=ignore)
    for name in ['ffmpeg.exe','ffprobe.exe']:
        shutil.copy2(tools/'ffmpeg/6.1.1'/name,out/name)
# Use the installed x64 Microsoft Visual C++ redistributable (2019 is too old).
import os
crt = Path(os.environ['SystemRoot'])/'System32'
for dll in ['msvcp140.dll','msvcp140_1.dll','vcruntime140.dll','vcruntime140_1.dll']:
    shutil.copy2(crt/dll,py/dll)
model = out/'whisper-large-v2'
model.mkdir(exist_ok=True)
for name in ['config.json','tokenizer.json','vocabulary.txt','model.bin']:
    shutil.copy2(tools/'stt/large-v2'/name,model/name)
with (model/'model.bin').open('rb') as stream:
    digest = hashlib.sha256()
    for block in iter(lambda:stream.read(1024*1024),b''):
        digest.update(block)
if digest.hexdigest()!='bf2a9746382e1aa7ffff6b3a0d137ed9edbd9670c3b87e5d35f5e85e70d0333a':
    sys.exit('Invalid Large-v2 model')
site = tools/'asr-venv/Lib/site-packages'
for dll in (site/'nvidia').glob('*/bin/*.dll'):
    shutil.copy2(dll,py/dll.name)
for license in site.glob('nvidia*.dist-info/**/*icense.txt'):
    shutil.copy2(license,out/(license.relative_to(site).parts[0]+'-license.txt'))
subprocess.run([py/'python.exe','-IBc','from faster_whisper import WhisperModel; import sys; WhisperModel(sys.argv[1],device="cpu",compute_type="int8",local_files_only=True)',model],check=True)
