const {runtime} = require('../../config/runtime');

// These stages only need cloud transcripts and the text model. Other cut
// stages run desktop executables or prepare a local editing project.
const picking = new Set(['cut_units', 'cut_scan', 'cut_rank', 'cut_bounds', 'cut_board']);
function supportsScript(key) {
  return !key.startsWith('cut_') || picking.has(key) || runtime().local;
}
function supportsTemplate(key) {
  return key !== 'live_cut' || runtime().local;
}
module.exports = {supportsScript, supportsTemplate};
