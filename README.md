# LiveFlow - 直播视频处理系统

直播视频自动化处理系统，用于将直播视频转换为公众号文章。支持视频转码、ASR语音识别、AI内容生成等完整工作流。

## 功能特性

- 🎬 **视频处理**：自动转码为高质量音频，支持降噪和响度标准化
- 🎤 **语音识别**：接入腾讯云 ASR，自动生成时间轴字幕
- 🤖 **AI 内容生成**：
  - 分段总结：智能提取核心观点
  - 公众号文章：自动生成深度文章
  - 时间轴：生成内容时间节点
  - 短视频打点：识别精彩片段
  - 配图生成：AI 自动生成配图
- 📁 **文件管理**：按任务自动归档，支持定期清理
- 🌐 **Web 界面**：简洁的上传和管理界面

## 技术栈

| 类别 | 技术 |
|------|------|
| 后端框架 | Express.js |
| 数据库 | SQLite (sql.js) |
| 视频处理 | ffmpeg |
| 云服务 | 腾讯云 COS、ASR |
| AI 服务 | 腾讯混元 / 阿里云（可切换） |
| 前端 | 原生 HTML/CSS/JavaScript |

## 目录结构

```
LiveFlow/
├── agent/                    # AI 提示词模板
│   ├── 分段总结提示词.md
│   ├── 短视频打点提示词.md
│   ├── 时间轴提示词.md
│   ├── 生图文章提示词.md
│   ├── 公众号文章提示词.md
│   └── 公众号配图提示词.md
├── app/                      # Web 应用
│   ├── server.js            # Express 服务器
│   ├── database.js          # SQLite 数据库
│   ├── routes/              # API 路由
│   └── public/              # 前端文件
├── config/                   # 配置文件
│   ├── index.js             # 配置入口
│   ├── ai.js                # AI 模型配置
│   └── .env.example         # 环境变量模板
├── script/                   # 核心处理脚本
│   ├── 01_transcode.js      # 视频转音频
│   ├── 02_upload_cos.js     # 上传 COS
│   ├── 03_asr.js            # ASR 识别
│   ├── 04_split_srt.js      # 拆分字幕
│   ├── 05_merge_srt.js      # 合并字幕
│   ├── 06_gen_summary.js    # 生成分段总结
│   ├── 07_merge_summary.js  # 合并总结
│   ├── 08_gen_article.js    # 生成公众号文章
│   ├── 09_gen_image_article.js # 生成生图文章
│   ├── 10_gen_cover.js      # 生成配图
│   ├── 11_gen_timeline.js   # 生成时间轴
│   ├── 12_gen_clips.js      # 生成短视频打点
│   ├── 14_cleanup.js        # 定期清理
│   └── workflow.js          # 主工作流调度
├── utils/                    # 工具函数
│   ├── logger.js            # 日志工具
│   └── helpers.js           # 辅助函数
├── upload/                   # 上传文件存储
├── data/                     # 数据库文件
└── logs/                     # 日志文件
```

## 快速开始

### 1. 环境要求

- Node.js >= 18.0.0
- ffmpeg（需系统安装）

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

### 3. 配置环境变量

```bash
# 复制配置模板
cp config/.env.example config/.env

# 编辑配置文件
vim config/.env  # 或使用其他编辑器
```

**必须配置的项目：**

```env
# 腾讯云配置
TENCENT_SECRET_ID=your_secret_id
TENCENT_SECRET_KEY=your_secret_key
COS_BUCKET=your-bucket-name

# AI 模型配置
MODEL_A_NAME=hunyuan-lite
MODEL_B_NAME=hunyuan-pro
MODEL_C_NAME=hunyuan-vision
```

### 4. 启动服务

```bash
npm start
```

访问 http://localhost:3000 即可使用 Web 界面。

## 配置说明

### AI 模型配置

系统支持三组 AI 模型配置，可根据需要选择不同的模型：

| 模型 | 用途 | 默认配置 |
|------|------|----------|
| Model A | 分段总结、时间轴、短视频打点 | hunyuan-lite |
| Model B | 公众号文章、生图文章 | hunyuan-pro |
| Model C | 配图生成 | hunyuan-vision |

**切换到阿里云：**

```env
MODEL_A_PROVIDER=aliyun
MODEL_A_NAME=qwen-turbo
MODEL_A_BASE_URL=https://dashscope.aliyuncs.com/api/v1

ALIYUN_API_KEY=your_aliyun_api_key
```

### 字幕拆分配置

```env
SRT_SEGMENT_MINUTES=20    # 每段时长（分钟）
SRT_OVERLAP_MINUTES=1     # 前后重叠（分钟）
```

### AI 调用配置

```env
AI_TEMPERATURE=0.7        # 生成温度
AI_TOP_P=0.8              # Top-P 采样
AI_MAX_TOKENS=4096        # 最大 Token 数
AI_RETRY_COUNT=3          # 失败重试次数
AI_RETRY_DELAY=1000       # 重试间隔（毫秒）
```

## API 接口

### 上传相关

```
POST /api/upload           # 上传视频文件
POST /api/url              # 通过 URL 下载视频
GET  /api/tasks            # 获取任务列表
GET  /api/tasks/:id        # 获取任务详情
DELETE /api/tasks/:id      # 删除任务
```

### 工作流控制

```
POST /api/tasks/:id/start  # 启动工作流
GET  /api/tasks/:id/status # 查询任务进度
POST /api/tasks/:id/cancel # 取消任务
POST /api/tasks/:id/retry  # 重试失败任务
```

### 文件管理

```
GET  /api/files            # 列出所有文件夹
GET  /api/files/:folder    # 获取文件夹内容
GET  /api/files/:folder/:filename  # 获取文件内容
DELETE /api/files/:folder  # 删除文件夹
```

## 工作流流程

```
视频上传
    ↓
视频转码 → 上传 COS → ASR 识别 → 拆分字幕 → 合并字幕
    ↓
生成分段总结 → 合并总结
    ↓
┌─────────────────────────────────────────┐
│  生成公众号文章  │  生成时间轴  │  短视频打点  │  生成配图  │
└─────────────────────────────────────────┘
```

## 命令行使用

每个脚本都可以独立运行：

```bash
# 视频转码
npm run transcode -- /path/to/video.mp4 /output/dir

# 上传 COS
npm run upload -- /path/to/file.mp3

# ASR 识别
npm run asr -- https://cos-url/audio.mp3 /output/subtitle.srt

# 运行完整工作流
npm run workflow -- /path/to/video.mp4
```

## 定期清理

系统会自动清理一周前的临时文件，也可以手动执行：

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
npm run workflow   # 运行工作流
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