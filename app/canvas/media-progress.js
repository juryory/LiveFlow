function timeToSeconds(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
  if (!match) return null;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) ? seconds : null;
}

/** FFmpeg emits microseconds for both out_time_us and legacy out_time_ms. */
function processedTime(frame) {
  for (const key of ['out_time_us', 'out_time_ms']) {
    if (typeof frame[key] !== 'string' || !/^-?\d+$/.test(frame[key])) continue;
    const microseconds = Number(frame[key]);
    if (Number.isFinite(microseconds)) return Math.max(0, microseconds / 1000000);
  }
  return timeToSeconds(frame.out_time);
}

/** Incremental parser for `-progress pipe:1`, including split CRLF records. */
function createFfmpegProgressParser(onProgress) {
  let buffer = '';
  let frame = {};
  const line = value => {
    const separator = value.indexOf('=');
    if (separator <= 0) return;
    const key = value.slice(0, separator), data = value.slice(separator + 1).trim();
    frame[key] = data;
    if (key === 'progress') {
      onProgress({processedSeconds: processedTime(frame), finished: data === 'end'});
      frame = {};
    }
  };
  return {
    write(chunk) {
      buffer += String(chunk);
      const parts = buffer.split(/\r?\n/);
      buffer = parts.pop();
      for (const part of parts) line(part);
      if (buffer.length > 65536) buffer = '';
    },
    end() { if (buffer) line(buffer); buffer = ''; }
  };
}

function progressSnapshot(processedSeconds, totalSeconds) {
  const processed = typeof processedSeconds === 'number' && Number.isFinite(processedSeconds) && processedSeconds >= 0 ? processedSeconds : null;
  const total = typeof totalSeconds === 'number' && Number.isFinite(totalSeconds) && totalSeconds > 0 ? totalSeconds : null;
  return {
    mode: processed !== null && total !== null ? 'percent' : 'indeterminate',
    progress: processed !== null && total !== null ? Math.min(99.9, Math.max(0, processed / total * 100)) : null,
    ...(processed !== null ? {processedSeconds: processed} : {}),
    ...(total !== null ? {totalSeconds: total} : {})
  };
}

module.exports = {timeToSeconds, createFfmpegProgressParser, progressSnapshot};
