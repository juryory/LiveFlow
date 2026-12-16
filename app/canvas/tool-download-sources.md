# 本地工具下载源

2026-11-09 核对。安装仅使用清单中的固定版本和 HTTPS 国内镜像／官方发布源，不接受网页提交自定义下载地址。FFmpeg 和 Chrome 默认国内优先、官方备用；yt-dlp 和 DeepFilterNet 提供官方源。详细官方校验记录见 [tool-official-sources.md](tool-official-sources.md)。

## FFmpeg 6.1.1 / Windows x64

- [上游发布与 SHA-256](https://github.com/eugeneware/ffmpeg-static/releases/expanded_assets/b6.1.1)
- [上游镜像配置说明](https://github.com/eugeneware/ffmpeg-static)
- [npmmirror FFmpeg 文件](https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.1.1/ffmpeg-win32-x64.gz)
- [npmmirror ffprobe 文件](https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.1.1/ffprobe-win32-x64.gz)

两个 gzip 包的 SHA-256 分别为 `8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77` 和 `f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d`，来自上游发布页。二进制执行版本检查后才写入设置。

## Chrome for Testing 157.0.8103.38 / Windows x64

- [上游版本索引](https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json)
- [上游文件元数据](https://storage.googleapis.com/storage/v1/b/chrome-for-testing-public/o/157.0.8103.38%2Fwin64%2Fchrome-win64.zip)
- [npmmirror 文件](https://registry.npmmirror.com/-/binary/chrome-for-testing/157.0.8103.38/win64/chrome-win64.zip)
- [cnpm 的浏览器镜像配置](https://github.com/cnpm/binary-mirror-config)

文件大小为 210,600,182 bytes，上游 GCS 元数据中的 Base64 MD5 为 `Bb5JfjFokhTKihUwuldl/Q==`，与镜像响应一致。此 MD5 用于传输完整性检查，不是发布者签名或 SHA-256。下载后解包并用无界面浏览器检查版本。

## 其它工具

RNNoise 模型已在 `assets/rnnoise/sh.rnnn` 中提供，无需联网安装。yt-dlp 2026.10.26 和 DeepFilterNet 0.5.6 使用官方 Windows 独立 exe，无需另装 Python。

## 本地安装包导入

本地文件必须对应清单版本，按格式、字节数和摘要识别，不依赖文件名。FFmpeg 两个 gzip 包也可分别换成上游对应的原始 exe：ffmpeg 82,797,568 bytes，SHA-256 `04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00`；ffprobe 82,668,032 bytes，SHA-256 `3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4`。两个组件均齐全后才验证执行。Chrome 导入同版完整 ZIP；yt-dlp 与 DeepFilterNet 导入同版官方 exe。

文件上传在现有设置鉴权和同源检查之后，流式落盘到 `data/tools/.incoming/<request-id>`，每文件最多 1 GiB、每次最多 4 文件。导入与在线下载共用隔离解压、程序版本验证和路径保存事务；失败／取消保留原设置并清理该请求临时目录。已安装同版相同摘要的镜像与官方包可复用。
