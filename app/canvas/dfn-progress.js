const fs = require('fs');

const SAMPLE_RATE = 48000;
const SEGMENT_SECONDS = 30;
const OVERLAP_SECONDS = 2;

/** Keep boundaries in samples: completed pieces partition the source exactly. */
function planDfnSegments(duration, segmentSeconds = SEGMENT_SECONDS) {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('DeepFilterNet 需要可读取的音频时长');
  }
  if (!Number.isInteger(segmentSeconds) || segmentSeconds < 5 || segmentSeconds > 300) throw new Error('DeepFilterNet 分段长度必须为 5 至 300 秒的整数');
  const totalSamples = Math.round(duration * SAMPLE_RATE);
  const segmentSamples = Math.max(1, Math.round(segmentSeconds * SAMPLE_RATE));
  const overlap = OVERLAP_SECONDS * SAMPLE_RATE;
  if (!Number.isSafeInteger(totalSamples) || totalSamples < 1) throw new Error('DeepFilterNet 音频时长超出范围');
  const count = Math.ceil(totalSamples / segmentSamples);
  if (count > 100000) throw new Error('DeepFilterNet 音频分片数量超出范围');
  return Array.from({length: count}, (_, index) => {
    const startSample = index * segmentSamples;
    const endSample = Math.min(totalSamples, startSample + segmentSamples);
    const inStartSample = Math.max(0, startSample - overlap);
    const desiredEnd = endSample + overlap;
    const inEndSample = Math.min(totalSamples, desiredEnd);
    return {index, segmentSeconds, startSample, endSample, inStartSample, inEndSample,
      // The official -D CLI removes its delay from the output. Real context,
      // or silence after the source end, keeps the retained final sample safe.
      padEndSamples: desiredEnd - inEndSample,
      cropStartSample: startSample - inStartSample,
      cropEndSample: endSample - inStartSample};
  });
}

function dfnCompletionSnapshot(segments, completedIds) {
  const done = new Set(completedIds);
  const totalSamples = segments.reduce((sum, segment) => sum + segment.endSample - segment.startSample, 0);
  const completedSamples = segments.reduce((sum, segment) => sum + (done.has(segment.index) ? segment.endSample - segment.startSample : 0), 0);
  return {mode: 'percent', progress: Math.min(99.9, totalSamples > 0 ? completedSamples / totalSamples * 100 : 0),
    progressBasis: 'completed-audio', segmentSeconds: segments[0]?.segmentSeconds || SEGMENT_SECONDS,
    completed: segments.filter(segment => done.has(segment.index)).length, total: segments.length,
    processedSeconds: completedSamples / SAMPLE_RATE, totalSeconds: totalSamples / SAMPLE_RATE};
}

/** At most N workers; after a failure await every active worker before cleanup. */
async function runDfnQueue(segments, concurrency, worker, checkpoint = () => {}) {
  const results = new Array(segments.length);
  let next = 0, failure;
  const run = async () => {
    for (;;) {
      if (failure || next >= segments.length) return;
      const index = next++;
      try {
        checkpoint();
        results[index] = await worker(segments[index]);
      } catch (error) {failure ||= error;}
    }
  };
  const count = Math.max(1, Math.min(4, Math.floor(concurrency) || 1, segments.length));
  await Promise.all(Array.from({length: count}, run));
  if (failure) throw failure;
  return results;
}

/** Inspect only RIFF headers, never load the PCM payload into JavaScript. */
function pcmWavSamples(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, header = Buffer.alloc(16);
    if (fs.readSync(fd, header, 0, 12, 0) !== 12 || header.toString('ascii', 0, 4) !== 'RIFF'
      || header.toString('ascii', 8, 12) !== 'WAVE') throw new Error('DeepFilterNet 分片不是有效的 WAV');
    let offset = 12, format;
    for (let entries = 0; offset + 8 <= size && entries < 10000; entries += 1) {
      fs.readSync(fd, header, 0, 8, offset);
      const type = header.toString('ascii', 0, 4), length = header.readUInt32LE(4);
      if (offset + 8 + length > size) throw new Error('DeepFilterNet 分片 WAV 数据不完整');
      if (type === 'fmt ') {
        if (length < 16) throw new Error('DeepFilterNet 分片 WAV 格式无效');
        fs.readSync(fd, header, 0, 16, offset + 8);
        format = {codec: header.readUInt16LE(0), channels: header.readUInt16LE(2),
          rate: header.readUInt32LE(4), alignment: header.readUInt16LE(12), bits: header.readUInt16LE(14)};
      } else if (type === 'data') {
        if (format?.codec !== 1 || format.channels !== 1 || format.rate !== SAMPLE_RATE
          || format.bits !== 16 || format.alignment !== 2 || length % 2) throw new Error('DeepFilterNet 分片需要 48kHz 单声道 PCM');
        return length / 2;
      }
      offset += 8 + length + length % 2;
    }
    throw new Error('DeepFilterNet 分片缺少 PCM 数据');
  } finally {fs.closeSync(fd);}
}

module.exports = {SAMPLE_RATE, SEGMENT_SECONDS, OVERLAP_SECONDS, planDfnSegments, dfnCompletionSnapshot, runDfnQueue, pcmWavSamples};
