# LiveFlow - 直播视频处理系统

直播视频自动化处理系统，用于将直播视频转换为公众号文章、长图、短视频素材。支持视频转码降噪、ASR语音识别、多模型AI内容生成、断点续跑工作流与可视化 Web 管理界面。

## 功能特性

- 🎬 **视频/音频处理**：自动转码为高质量音频，支持三档降噪引擎（DeepFilterNet 分片并行 / RNNoise / afftdn 频域降噪，逐级降级不阻断流程）、高通低通、响度标准化
- 📥 **多来源导入**：本地拖拽上传，或填写视频地址由服务器用 yt-dlp（未配置时回退直接下载）拉取
- 🎤 **语音识别**：接入腾讯云 ASR，自动生成带时间轴的 SRT 字幕
- 🤖 **AI 内容生成**（8 类任务均可独立绑定模型）：
  - 分段总结、时间轴、短视频打点：基于拆分/合并字幕生成
  - 公众号文章（含两个版本）、生图文章：基于分段总结生成
  - 配图生成：AI 图片生成，尺寸按官方约束校验，配图与生图文章配图可分别配置分辨率
  - HTML 长图：以文章为素材、参照风格参考网页生成单文件 HTML，再渲染成 PNG 长图
  - 短视频逐字稿：将 ASR 字幕软切为 ≤16 字/条的短句字幕，可直接导入剪映/CapCut
- 🔌 **多模型源接入**：支持 OpenAI 兼容 / Anthropic / Gemini 协议的任意模型源，自动发现模型列表、测试连通性，8 类生成任务各自独立绑定模型（不再局限于固定的模型A/B/C）
- 🖼️ **HTML 长图两条渲染路径**：服务器侧 puppeteer-core 无头浏览器整页截图（含 snap 版 Chromium 的可操作报错提示），或浏览器端 html2canvas 离线兜底下载
- 🔁 **断点续跑工作流**：任务按步骤持久化到 SQLite，支持失败重试、指定步骤分支重跑、多步骤并行分组执行，通过 SSE 实时推送日志
- 📁 **文件管理**：按任务时间戳自动归档，本地/云端定期清理过期文件（可配置周期）
- 🌐 **Web 界面**：上传与任务管理、腾讯云 COS 云端文件浏览、系统设置（含首次运行自动生成管理员密码、登录节流保护）

## 技术栈

| 类别 | 技术 |
|------|------|
| 后端框架 | Express.js |
| 数据库 | SQLite (sql.js) |
| 视频/音频处理 | ffmpeg、DeepFilterNet / RNNoise（可选外部降噪引擎） |
| 无头截图 | puppeteer-core（外部 Chrome/Chromium） |
| 视频下载 | yt-dlp（可选，未配置时回退直接下载） |
| 云服务 | 腾讯云 COS、腾讯云 ASR |
| AI 服务 | 任意 OpenAI 兼容 / Anthropic / Gemini 协议模型源（腾讯混元、阿里云百炼等） |
| 前端 | 原生 HTML/CSS/JavaScript，html2canvas（本地 vendor，离线可用） |

## 目录结构

```
LiveFlow/
├── agent/                          # AI 提示词模板 + HTML长图风格参考
│   ├── 分段总结提示词.md
│   ├── 短视频打点提示词.md
│   ├── 时间轴提示词.md
│   ├── 生图文章提示词.md
│   ├── 公众号文章提示词.md
│   ├── 公众号文章2提示词.md
│   ├── 公众号配图提示词.md
│   ├── HTML提示词.md               # HTML长图生成提示词
│   └── HTML参考网页.html           # HTML长图风格参考（换风格直接替换此文件）
├── app/                             # Web 应用
│   ├── server.js                   # Express 服务器
│   ├── database.js                 # SQLite 数据库
│   ├── routes/                     # API 路由
│   │   ├── upload.js               # 上传 / URL下载 / 任务列表
│   │   ├── workflow.js             # 工作流启动/状态/重试/分支/日志
│   │   ├── files.js                # 本地文件浏览/打包下载/删除
│   │   ├── cos_files.js            # 云端(COS)文件浏览/删除
│   │   └── settings.js             # 系统设置、连通性测试、模型发现
│   └── public/                     # 前端文件（index / cos-files / settings 三个页面）
├── config/                          # 配置文件
│   ├── index.js                    # 配置入口（服务器/腾讯云/ASR/字幕拆分/AI/工具路径/降噪）
│   ├── ai.js                       # 多模型源与任务模型绑定
│   ├── aiProviderAdapters.js       # OpenAI/Anthropic/Gemini 协议适配
│   ├── imageSize.js                # 生图尺寸校验（依据 gpt-image 官方约束）
│   ├── settingsStore.js            # 运行时设置存取（持久化于 SQLite，可通过设置页热更新）
│   └── .env.example                # 环境变量模板（首次启动兜底）
├── script/                          # 核心处理脚本（编号即工作流顺序参考）
│   ├── 01_transcode.js             # 视频转音频 + 降噪 + 响度标准化
│   ├── 02_upload_cos.js            # 上传 COS
│   ├── 03_asr.js                   # ASR 识别
│   ├── 04_split_srt.js             # 拆分字幕
│   ├── 05_merge_srt.js             # 拆分字幕两两合并
│   ├── 06_gen_summary.js           # AI生成分段总结（含 callAI/loadPrompt 公共封装）
│   ├── 07_merge_summary.js         # 合并分段总结
│   ├── 08_gen_article.js           # AI生成公众号文章
│   ├── 09_gen_image_article.js     # AI生成生图文章
│   ├── 10_gen_cover.js             # AI生成配图
│   ├── 11_gen_timeline.js          # AI生成时间轴（支持 merge 子命令）
│   ├── 12_gen_clips.js             # AI生成短视频打点（支持 merge 子命令）
│   ├── 13_render_html.js           # Markdown → 可预览 HTML
│   ├── 14_cleanup.js               # 定期删除过期文件（本地+COS）
│   ├── 15_gen_short_subtitle.js    # 短视频逐字稿（≤16字软切）
│   ├── 16_gen_html_article.js      # AI生成HTML长图（单文件网页）
│   ├── 17_render_long_image.js     # HTML长图 → PNG（puppeteer-core 无头截图）
│   └── workflow.js                 # 主工作流调度（断点续跑/并行分组/状态持久化）
├── utils/                           # 工具函数
│   ├── logger.js                   # 日志工具（按日期落盘）
│   ├── logBus.js                   # 任务日志 SSE 事件总线
│   ├── helpers.js                  # 通用辅助函数（SRT解析等）
│   ├── httpErrors.js               # 统一错误响应
│   ├── envValidator.js             # 启动时校验关键配置
│   ├── loginThrottle.js            # 设置页登录节流
│   ├── settingsAuth.js             # 设置页密码鉴权 + 首次运行自动生成密码
│   └── cleanupScheduler.js         # 定期清理调度器
├── upload/                          # 上传文件与产物存储（按 {yyyymmdd_hhmmss} 归档）
├── data/                            # SQLite 数据库文件
└── logs/                            # 日志文件（按日期命名）
```

## 快速开始

### 1. 环境要求

- Node.js >= 18.0.0
- ffmpeg（需系统安装）
- 可选：外部 Chrome/Chromium（用于服务器端渲染 HTML 长图）、yt-dlp（用于 URL 导入）、DeepFilterNet 命令行（用于更优降噪效果）

**安装 ffmpeg：**

```bash
# macOS
brew install ffmpeg

# Ubuntu/Debian
sudo apt install ffmpeg

# Windows
# 下载 https://ffmpeg.org/download.html 并添加到 PATH
```

### 2. 安装依赖

```bash
git clone https://github.com/your-repo/LiveFlow.git
cd LiveFlow
npm install
```

### 3. 启动服务

```bash
npm start
```

访问 http://localhost:3000 使用上传/任务管理页面。

首次启动会自动生成设置页管理员初始密码，打印在启动日志中，同时写入 `data/initial-admin-password.txt`（仅显示一次，请尽快登录 `/settings.html` 修改）。

### 4. 完成配置

大部分配置项（腾讯云密钥、COS、ASR、模型源、降噪引擎、工具路径、字幕拆分参数等）**建议登录 `/settings.html` 在网页中完成**，改动即时生效、无需重启，且支持一键测试各项连通性（ffmpeg/yt-dlp/DeepFilterNet/Chrome/腾讯云/COS/ASR/模型源）。

也可以用环境变量兜底初始值（服务器首次读取时的默认值）：

```bash
cp config/.env.example config/.env
vim config/.env
```

```env
# 腾讯云配置
TENCENT_SECRET_ID=your_secret_id
TENCENT_SECRET_KEY=your_secret_key
COS_BUCKET=your-bucket-name
```

## Web 界面说明

| 页面 | 路径 | 说明 |
|------|------|------|
| 首页/任务管理 | `/` (`index.html`) | 拖拽或选择文件上传、填写地址导入、查看任务列表与工作流实时进度（SSE 日志） |
| 云端文件浏览 | `/cos-files` | 浏览、下载、删除腾讯云 COS 上已归档的产物 |
| 系统设置 | `/settings.html` | 密码登录后可见；配置工具路径、腾讯云/COS/ASR、模型源与任务模型绑定、降噪、字幕拆分、AI 调用参数，支持导入/导出配置与连通性自测 |

## 模型配置（多协议模型源 + 任务绑定）

系统不再局限于固定的模型 A/B/C，而是维护一组**模型源**（OpenAI 兼容 / Anthropic / Gemini 协议均可），每个模型源下可发现多个模型；8 类生成任务各自独立绑定所需模型：

| 任务 Key | 用途 | 能力 |
|----------|------|------|
| `summary` | 分段总结 | 文本 |
| `timeline` | 时间轴 | 文本 |
| `clips` | 短视频打点 | 文本 |
| `article` | 公众号文章1 | 文本 |
| `article2` | 公众号文章2 | 文本 |
| `imageArticle` | 生图文章 | 文本 |
| `htmlArticle` | HTML 长图 | 文本 |
| `cover` | 配图生成 | 图片 |

在设置页「模型源」中新增模型源（填 Base URL + API Key，可自动发现模型列表并测试连通性），再到「任务模型绑定」中为每个任务选择对应模型即可。旧版 `MODEL_A/B/C_*` 环境变量配置会在首次启动时自动迁移为等价的模型源与绑定。

## 音频降噪配置

转码步骤会按以下优先级自动选择降噪引擎，前一级不可用/失败则自动降级，不会阻断工作流：

1. **DeepFilterNet**（`DEEPFILTER_BIN` 配置外部可执行文件）：效果最好，单线程较慢，支持切片并行加速（`DEEPFILTER_CHUNKS`，默认 2）
2. **RNNoise (arnndn)**：内置模型，`AUDIO_DENOISE_MIX` 控制降噪强度（-1~1，越大降噪越彻底）
3. **afftdn 频域降噪**：ffmpeg 内置兜底方案

## 生图尺寸配置

配图（`IMAGE_SIZE_COVER`）与生图文章配图（`IMAGE_SIZE_IMAGE_ARTICLE`）可分别配置分辨率，取值需满足：宽高均为 16 的倍数、不小于 256、长边 ≤3840 短边 ≤2160、宽高比在 1:3~3:1 之间，或填 `auto` 交由模型决定；非法值运行时自动回退到默认值，不会导致生图崩溃。

## API 接口

### 上传相关

```
POST /api/upload                  # 上传视频文件
POST /api/url                     # 通过 URL 下载视频（优先 yt-dlp，未配置则直接下载）
GET  /api/tasks                   # 获取任务列表
GET  /api/tasks/:id                # 获取任务详情
DELETE /api/tasks/:id              # 删除任务
```

### 工作流控制

```
POST /api/tasks/:id/start          # 启动完整工作流
POST /api/tasks/:id/execute        # 执行/续跑指定步骤
GET  /api/tasks/:id/status         # 查询任务与各步骤进度
POST /api/tasks/:id/cancel         # 取消任务
POST /api/tasks/:id/retry          # 重试失败步骤
POST /api/tasks/:id/branch         # 从指定步骤分支重跑
GET  /api/tasks/:id/logs           # 任务日志（SSE 实时流）
```

### 文件管理（本地）

```
GET  /api/files                    # 列出所有任务文件夹
GET  /api/files/content            # 获取指定文件内容
GET  /api/files/:folder            # 获取文件夹内容
GET  /api/files-archive/:folder    # 打包下载整个任务文件夹
DELETE /api/files/:folder          # 删除文件夹
```

### 云端文件管理（COS）

```
GET  /api/cos-files                        # 列出云端归档
GET  /api/cos-files/:folder/:filename      # 获取云端文件
GET  /api/cos-archive/:folder              # 打包下载云端文件夹
DELETE /api/cos-files/:folder              # 删除云端文件夹
DELETE /api/cos-files/:folder/:filename    # 删除云端单个文件
```

### 系统设置

```
GET  /api/settings/auth/status             # 登录状态
POST /api/settings/auth/login              # 登录（含节流保护）
POST /api/settings/auth/logout             # 登出
GET  /api/settings                         # 获取当前配置
POST /api/settings                         # 保存配置
GET  /api/settings/export                  # 导出配置
POST /api/settings/import                  # 导入配置
GET  /api/browse                           # 服务器文件系统浏览（用于选工具路径）
POST /api/settings/test-ffmpeg             # 测试 ffmpeg
POST /api/settings/test-ytdlp              # 测试 yt-dlp
POST /api/settings/test-deepfilter         # 测试 DeepFilterNet
POST /api/settings/test-chrome             # 测试 Chrome/Chromium
POST /api/settings/test-tencent            # 测试腾讯云密钥
POST /api/settings/test-cos                # 测试 COS
POST /api/settings/test-asr                # 测试 ASR
POST /api/settings/test-model-source       # 测试模型源连通性
POST /api/settings/discover-models         # 自动发现模型源下的模型列表
POST /api/settings/test-model              # 测试指定任务绑定的模型
```

## 工作流流程

```
视频上传/URL导入
    ↓
转码(降噪) → 上传COS → ASR识别
    ↓
┌─ 拆分字幕 ──────┬─ 短视频逐字稿 ─┐
    ↓
┌─ 两两合并字幕 ──┬─ 分段总结 ───┬─ 生成完整字幕 ┐
    ↓
┌─ 合并总结 ──────┬─ 分段短视频打点 ┬─ 分段时间轴 ┐
    ↓
┌─ 合并打点 ─┬─ 合并时间轴 ─┬─ 公众号文章1 ─┬─ 公众号文章2 ─┬─ 生图文章 ┐
    ↓
配图 / 生图文章配图（软失败，不阻断已完成产物）
    ↓
HTML长图（默认关闭，需先在设置页绑定 HTML长图 模型；软失败）
```

同一括号内的步骤会并行执行；音频降噪在转码完成后即在后台并行跑完整个流程，不阻塞后续步骤。每个任务的步骤状态持久化在 SQLite，支持失败重试、从指定步骤分支重跑；进度和日志通过 SSE 实时推送到前端。

## 命令行使用

每个脚本都可以独立运行：

```bash
# 视频转码（含降噪）
npm run transcode -- /path/to/video.mp4 /output/dir

# 上传 COS
npm run upload -- /path/to/file.mp3

# ASR 识别
npm run asr -- https://cos-url/audio.mp3 /output/subtitle.srt

# 短视频逐字稿（≤16字软切）
npm run short-subtitle -- /path/to/subtitle.srt

# 生成HTML长图（AI生成单文件网页）
npm run gen-html-article -- /path/to/公众号文章2.md /output/长图.html

# HTML长图 → PNG（需配置 CHROME_PATH）
npm run render-long-image -- /path/to/长图.html /output/长图.png

# 运行完整工作流
npm run workflow -- /path/to/video.mp4
```

## 定期清理

系统会按配置的周期自动清理临时文件（服务器启动时开启调度器），也可以手动执行：

```bash
# 清理本地和云端
npm run cleanup

# 仅清理本地
npm run cleanup -- --local

# 仅清理 COS
npm run cleanup -- --cos
```

## 开发

### 项目脚本

```bash
npm start          # 启动服务器
npm run dev        # 开发模式（自动重启）
npm run workflow   # 运行完整工作流
npm run cleanup    # 清理临时文件
```

### 日志

日志文件存储在 `logs/` 目录，按日期命名：

```
logs/2026-03-25.log
```

## 许可证

MIT License

## 贡献

欢迎提交 Issue 和 Pull Request。
