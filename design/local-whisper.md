# 本地 Whisper 语音识别

在画布左下角「系统设置 → 语音识别」选择「本地 · Whisper」，填写 Python 路径和模型目录。支持 Whisper large-v2 的 faster-whisper / CTranslate2 模型：目录必须包含非空的 `model.bin`、`config.json` 和 `tokenizer.json`。OpenAI 原始 `.pt` 权重需要先转换格式。

Python 环境需安装 `faster-whisper`。已有可用环境可以直接填写其 Python 可执行文件，不必重复安装或下载模型。说话人区分默认关闭，仅开启时需要额外安装 `pyannote.audio` 并配置本地 Pyannote 模型；Whisper 本身不提供说话人区分。

CPU 推荐 `int8` 精度；NVIDIA GPU 可选 `float16` 或 `int8_float16`，并需要与 CTranslate2 版本匹配的 CUDA/cuDNN 运行库。当前使用 CUDA 12 / cuDNN 9；Windows 自动设备模式检测到运行库缺失时回退 CPU，默认精度转为 int8。显式选择 CUDA 时会提示缺失依赖；显式选择 CPU 不支持的 float16 精度会提示修改配置。

导入音频后连接「语音识别」节点即可运行；视频先连接「音频转码」节点。节点可以覆盖全局默认来源、设备和精度，也可指定 `zh`、`en` 等语言，留空自动检测。热词用作 Whisper 的初始提示。显式保存了云服务来源的旧节点需要手动切换到本地。

输出包含 SRT 字幕、TXT 文字稿和含时间戳的 JSON 转写，可以继续连接总结、字幕加工等节点。识别进程禁用网络，不上传音频，也不自动下载模型。进度、取消和超时沿用画布执行流程。

开发验证：`python script/canvas_asr.test.py` 与 `node --test app/canvas/universal-asr.test.js app/canvas/settings.test.js`。测试使用替身模型；真实模型需另行运行一段实际音频检查推理与输出。

运行库要求参考 [faster-whisper 官方说明](https://github.com/SYSTRAN/faster-whisper#gpu)。
