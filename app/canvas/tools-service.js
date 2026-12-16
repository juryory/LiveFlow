const path = require('path');
const config = require('../../config');
const {settingsStore} = require('../../config/settingsStore');
const {tools} = require('./tool-download-catalog');

let managedInstaller;
function getToolInstaller() {
  if (!managedInstaller) {
    const {ToolInstaller} = require('./tool-installer');
    managedInstaller = new ToolInstaller({
      rootDir: path.join(config.server.dataDir, 'tools'), tools,
      getSetting: key => settingsStore.get(key, ''),
      saveSettings: patch => {
        settingsStore.setMany(patch);
        if (patch.FFMPEG_PATH) require('fluent-ffmpeg').setFfmpegPath(patch.FFMPEG_PATH);
      }
    });
  }
  return managedInstaller;
}

module.exports = {getToolInstaller};
