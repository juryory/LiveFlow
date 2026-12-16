// Pinned packages only. Browser requests cannot supply URLs or hashes.
const mirrorHosts = ['registry.npmmirror.com', 'cdn.npmmirror.com'];
const githubHosts = ['github.com', 'release-assets.githubusercontent.com'];
const mirrorHome = 'https://registry.npmmirror.com/binary.html';
const platforms = ['win32-x64'];
const unsupportedReason = '当前自动部署适配 Windows 64 位，其它系统可继续手动设置工具路径。';
const chromeVersion = '157.0.8103.38';
const ffmpegFiles = [
  {name: 'ffmpeg.exe / ffmpeg-win32-x64.gz', label: 'FFmpeg 主程序', hint: '6.1.1 的 exe 或 gzip 包', accept: '.exe,.gz'},
  {name: 'ffprobe.exe / ffprobe-win32-x64.gz', label: 'ffprobe 探测程序', hint: '必须同时选择，同样使用 6.1.1', accept: '.exe,.gz'}
];
function ffmpegSource(id, label, homeUrl, root, allowedHosts) {
  return {
    id, label, homeUrl, sourceType: id === 'official' ? 'official' : 'mirror',
    version: '6.1.1', allowedHosts, localFiles: ffmpegFiles,
    url: `${root}/ffmpeg-win32-x64.gz`, format: 'gzip', executable: 'ffmpeg.exe',
    verifyArgs: ['-version'], verifyPattern: 'ffmpeg version 6\\.1\\.1', maxExtractedBytes: 350 * 1024 * 1024,
    artifacts: [
      {
        url: `${root}/ffmpeg-win32-x64.gz`, format: 'gzip', executable: 'ffmpeg.exe',
        expectedBytes: 29581307, maxDownloadBytes: 40 * 1024 * 1024,
        sha256: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77',
        verifyArgs: ['-version'], verifyPattern: 'ffmpeg version 6\\.1\\.1',
        local: [{format: 'raw', executable: 'ffmpeg.exe', expectedBytes: 82797568, maxDownloadBytes: 100 * 1024 * 1024,
          sha256: '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00'}]
      },
      {
        url: `${root}/ffprobe-win32-x64.gz`, format: 'gzip', executable: 'ffprobe.exe',
        expectedBytes: 29521644, maxDownloadBytes: 40 * 1024 * 1024,
        sha256: 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d',
        verifyArgs: ['-version'], verifyPattern: 'ffprobe version 6\\.1\\.1',
        local: [{format: 'raw', executable: 'ffprobe.exe', expectedBytes: 82668032, maxDownloadBytes: 100 * 1024 * 1024,
          sha256: '3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4'}]
      }
    ]
  };
}
function chromeSource(id, label, homeUrl, url, allowedHosts) {
  return {
    id, label, homeUrl, url, allowedHosts, sourceType: id === 'official' ? 'official' : 'mirror', version: chromeVersion,
    format: 'zip', executable: 'chrome-win64/chrome.exe', expectedBytes: 210600182,
    maxDownloadBytes: 240 * 1024 * 1024, maxExtractedBytes: 900 * 1024 * 1024,
    md5: 'Bb5JfjFokhTKihUwuldl/Q==', verifyKind: 'chrome', verifyPattern: '157\\.0\\.8103\\.38',
    localFiles: [{name: 'chrome-win64.zip', label: 'Chrome for Testing 完整包', hint: `${chromeVersion} / win64；保留完整 ZIP`, accept: '.zip'}]
  };
}
const tools = [
  {
    id: 'ffmpeg', name: 'FFmpeg / ffprobe', settingKey: 'FFMPEG_PATH',
    description: '用于音视频转码、时长检测和降噪；同时部署 FFmpeg 与 ffprobe。', platforms, unsupportedReason,
    sources: [
      ffmpegSource('npmmirror', 'npmmirror 国内镜像', mirrorHome, 'https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.1.1', mirrorHosts),
      ffmpegSource('official', '官方发布源 · GitHub', 'https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1',
        'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1', githubHosts)
    ]
  },
  {
    id: 'chrome', name: 'Chrome for Testing', settingKey: 'CHROME_PATH',
    description: '用于把生成的 HTML 网页渲染成长图，独立于日常浏览器。', platforms, unsupportedReason,
    sources: [
      chromeSource('npmmirror', 'npmmirror 国内镜像', mirrorHome,
        `https://registry.npmmirror.com/-/binary/chrome-for-testing/${chromeVersion}/win64/chrome-win64.zip`, mirrorHosts),
      chromeSource('official', '官方发布源 · Google', 'https://googlechromelabs.github.io/chrome-for-testing/',
        `https://storage.googleapis.com/chrome-for-testing-public/${chromeVersion}/win64/chrome-win64.zip`, ['storage.googleapis.com'])
    ]
  },
  {
    id: 'ytdlp', name: 'yt-dlp', settingKey: 'YTDLP_PATH',
    description: '外部媒体下载工具，使用 Windows 独立程序，无需另装 Python。', platforms, unsupportedReason,
    sources: [{
      id: 'official', label: '官方发布源 · GitHub', sourceType: 'official', version: '2026.10.26', allowedHosts: githubHosts,
      homeUrl: 'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.10.26',
      url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.10.26/yt-dlp.exe',
      format: 'raw', executable: 'yt-dlp.exe', expectedBytes: 23575744, maxDownloadBytes: 32 * 1024 * 1024,
      sha256: 'f5389d3698ecde4ef06f4e6b1ce0294fe9ac1396228c8990b8d3416d6d177a7d',
      verifyArgs: ['--version'], verifyPattern: '^2026\\.10\\.26',
      localFiles: [{name: 'yt-dlp.exe', label: 'yt-dlp 独立程序', hint: '2026.10.26 / Windows x64', accept: '.exe'}]
    }]
  },
  {
    id: 'deepfilter', name: 'DeepFilterNet', settingKey: 'DEEPFILTER_BIN',
    description: '可选的音频降噪引擎，使用包含模型的 Windows 独立程序；也可继续选择内置 RNNoise。', platforms, unsupportedReason,
    sources: [{
      id: 'official', label: '官方发布源 · GitHub', sourceType: 'official', version: '0.5.6', allowedHosts: githubHosts,
      homeUrl: 'https://github.com/Rikorose/DeepFilterNet/releases/tag/v0.5.6',
      url: 'https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe',
      format: 'raw', executable: 'deep-filter.exe', expectedBytes: 26912256, maxDownloadBytes: 40 * 1024 * 1024,
      sha256: '75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915',
      verifyArgs: ['--version'], verifyPattern: 'deep_filter 0\\.5\\.6',
      localFiles: [{name: 'deep-filter-0.5.6-x86_64-pc-windows-msvc.exe', label: 'DeepFilterNet 独立程序', hint: '0.5.6 / Windows x64', accept: '.exe'}]
    }]
  }
];
module.exports = {tools};
