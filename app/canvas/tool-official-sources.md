# Windows x64 工具安装包来源

核验日期：2026-11-09。安装目录使用固定版本，避免 `latest` 在下载途中变化。升级目录时应重新核对包大小、校验值、解包入口和版本探测。

## yt-dlp 2026.10.26

此版本是核验时官方最新 stable。Windows x64 独立程序无需另装 Python。

- [官方发布页](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.10.26)
- [官方发布元数据](https://api.github.com/repos/yt-dlp/yt-dlp/releases/tags/2026.10.26)
- [下载 yt-dlp.exe](https://github.com/yt-dlp/yt-dlp/releases/download/2026.10.26/yt-dlp.exe)
- 大小：`23575744` bytes。
- SHA256：`f5389d3698ecde4ef06f4e6b1ce0294fe9ac1396228c8990b8d3416d6d177a7d`。
- 校验值由官方 [SHA2-256SUMS](https://github.com/yt-dlp/yt-dlp/releases/download/2026.10.26/SHA2-256SUMS) 和 GitHub asset `digest` 同时提供，实测下载文件亦一致。
- 包类型：原始 Windows PE 可执行文件；安装目标 `yt-dlp.exe`。
- 实测 `--version` 输出：`2026.10.26`。

## DeepFilterNet 0.5.6

核验时官方最新发布仍是 2023-08-31 的 `v0.5.6`。选择原生 `deep-filter` 命令行程序，不能用 PyPI 的 Python 包替代这个执行入口。

- [官方发布页](https://github.com/Rikorose/DeepFilterNet/releases/tag/v0.5.6)
- [官方发布元数据](https://api.github.com/repos/Rikorose/DeepFilterNet/releases/tags/v0.5.6)
- [下载 Windows x64 EXE](https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe)
- 大小：`26912256` bytes。
- SHA256：`75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915`。
- **此 SHA256 是核验时从上述官方 HTTPS 地址下载后本地计算的固定包指纹。** 旧版 GitHub asset 的 `digest` 为 `null`，该发布未列出独立 checksum 文件，不能标作发布者签署或发布者公开的摘要。
- 包类型：原始 Windows PE 可执行文件；安装目标 `deep-filter.exe`。
- 实测 `--version` 输出：`deep_filter 0.5.6`。

## FFmpeg / ffprobe b6.1.1

使用 [eugeneware/ffmpeg-static 的固定发布](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1)。这是当前国内镜像所镜像的同一上游包来源；它是第三方 Windows 构建发行方，不能称作 ffmpeg.org 自行发布的 Windows 构建。

大小和 SHA256 均由[发布 API](https://api.github.com/repos/eugeneware/ffmpeg-static/releases/tags/b6.1.1)及[官方发布 asset 列表](https://github.com/eugeneware/ffmpeg-static/releases/expanded_assets/b6.1.1)核对。gzip 的官方 HEAD 大小与现有国内镜像包一致。

| 文件 | 大小（bytes） | SHA256 |
| --- | ---: | --- |
| [ffmpeg-win32-x64.gz](https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-win32-x64.gz) | 29581307 | `8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77` |
| [ffprobe-win32-x64.gz](https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffprobe-win32-x64.gz) | 29521644 | `f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d` |
| [ffmpeg-win32-x64](https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-win32-x64) | 82797568 | `04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00` |
| [ffprobe-win32-x64](https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffprobe-win32-x64) | 82668032 | `3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4` |

原始两个 asset 没有 `.exe` 扩展名，但内容是 Windows PE；部署后分别命名为 `ffmpeg.exe`、`ffprobe.exe`。gzip 内容也对应这两个原始文件。

## Chrome for Testing 157.0.8103.38

- [Chrome for Testing 官方项目](https://github.com/GoogleChromeLabs/chrome-for-testing)
- [固定版本 Windows x64 ZIP](https://storage.googleapis.com/chrome-for-testing-public/157.0.8103.38/win64/chrome-win64.zip)
- [官方 GCS 对象元数据](https://storage.googleapis.com/storage/v1/b/chrome-for-testing-public/o/157.0.8103.38%2Fwin64%2Fchrome-win64.zip)
- 大小：`210600182` bytes。
- 官方 GCS `md5Hash`：`Bb5JfjFokhTKihUwuldl/Q==`，十六进制 `05be497e31689214ca8a1530ba5765fd`。
- HEAD 返回相同的 `content-length`、`x-goog-hash`，与国内镜像对应对象一致。
- 官方元数据不提供 SHA256；使用 GCS 发布的 MD5 验证传输完整性。MD5 不等同于数字签名。
- 包类型：ZIP；执行入口 `chrome-win64/chrome.exe`；需要保留同目录运行文件，不能仅拷贝 `chrome.exe`。

## 下载重定向域

本次实际下载或 HEAD 观察到以下跳转链：

| 来源 | 允许的精确主机名 | 实测跳转 |
| --- | --- | --- |
| GitHub Release（yt-dlp、DeepFilterNet、FFmpeg） | `github.com`、`release-assets.githubusercontent.com` | `github.com` → `release-assets.githubusercontent.com` |
| Google Chrome for Testing | `storage.googleapis.com` | 无跳转 |

每一跳均须保持 HTTPS，并逐跳检查主机白名单。不要持久化 GitHub 临时签名的重定向 URL，也不要将 `*.githubusercontent.com` 作为通配白名单。以后上游若更换 CDN 域名，应重新核验后再加入精确主机名。

## 核验范围

yt-dlp 和 DeepFilterNet 实际下载到系统临时目录，核对文件字节数、SHA256 并仅执行 `--version`。未执行媒体任务、云服务或修改用户设置。临时包供本轮安装验证复用，未作为项目资源纳入版本控制，验证结束后由执行验证的调用方清理。
