const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
function runtime() {
  const edition = process.env.LIVEFLOW_EDITION || 'local';
  if (!['local', 'cloud'].includes(edition)) throw new Error('LIVEFLOW_EDITION 必须为 local 或 cloud');
  const home = path.resolve(process.env.LIVEFLOW_HOME || (edition === 'cloud' ? path.join(projectRoot, 'server-data') : projectRoot));
  return {edition, local: edition === 'local', home,
    dataDir: path.join(home, 'data'), uploadDir: path.join(home, 'upload'), logDir: path.join(home, 'logs')};
}
module.exports = {runtime};
