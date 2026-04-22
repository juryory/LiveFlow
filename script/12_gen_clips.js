const fs = require('fs');
const path = require('path');
const config = require('../config');
const { callAI, loadPrompt } = require('./06_gen_summary');
const logger = require('../utils/logger');
const { ensureDir, sleep } = require('../utils/helpers');

const PART_FILE_RE = /-part(\d+(?:\+\d+)?)\.txt$/i;
const PART_MD_RE = /-part(\d+(?:\+\d+)?)\.md$/i;

const extractLeadingPartNumber = (label) => {
  const match = String(label).match(/^(\d+)/);
  return match ? Number(match[1]) : 0;
};

const listPartFiles = (dir, re) => {
  return fs.readdirSync(dir)
    .filter((file) => re.test(file))
    .sort((a, b) => {
      const la = a.match(re)?.[1] || '';
      const lb = b.match(re)?.[1] || '';
      return extractLeadingPartNumber(la) - extractLeadingPartNumber(lb);
    });
};

const generatePartClips = async (file, index, total, inputDir, outputDir, baseName, prompt, taskId = null) => {
  const inputPath = path.join(inputDir, file);
  const content = fs.readFileSync(inputPath, 'utf8');
  const partMatch = file.match(PART_FILE_RE);
  const partLabel = partMatch ? partMatch[1] : String(index + 1);
  const outputFile = path.join(outputDir, `${baseName}-短视频打点-part${partLabel}.md`);

  logger.info(`处理 ${file} (${index + 1}/${total})`, taskId);

  let attempts = 0;
  while (attempts < config.ai.retryCount) {
    attempts += 1;

    try {
      const clips = await callAI(prompt, content, 'clips');
      fs.writeFileSync(outputFile, clips, 'utf8');
      logger.success(`完成 ${file}`, taskId);
      return outputFile;
    } catch (err) {
      if (attempts >= config.ai.retryCount) {
        logger.error(`处理 ${file} 失败: ${err.message}`, taskId);
        throw err;
      }

      logger.warn(`第 ${attempts} 次重试 ${file}`, taskId);
      await sleep(config.ai.retryDelay * attempts);
    }
  }

  throw new Error(`处理 ${file} 失败`);
};

const generateClipsParts = async (inputDir, outputDir, taskId = null) => {
  logger.step('生成分段短视频打点', 'start', taskId);
  ensureDir(outputDir);

  const prompt = loadPrompt('短视频打点提示词');
  const files = listPartFiles(inputDir, PART_FILE_RE);

  if (files.length === 0) {
    logger.error('找不到两两合并后的字幕文件', taskId);
    throw new Error('找不到两两合并后的字幕文件');
  }

  logger.info(`找到 ${files.length} 份两两合并字幕需要打点`, taskId);

  const baseNameMatch = files[0]?.match(/^(.*?)-part\d+(?:\+\d+)?\.txt$/);
  const baseName = baseNameMatch?.[1] || '视频';
  const concurrency = Math.max(1, Math.min(10, Number(config.ai.summaryConcurrency) || 1));
  logger.info(`分段打点并发数: ${concurrency}`, taskId);

  const outputFiles = new Array(files.length);
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const currentIndex = cursor;
      cursor += 1;
      if (currentIndex >= files.length) return;

      outputFiles[currentIndex] = await generatePartClips(
        files[currentIndex],
        currentIndex,
        files.length,
        inputDir,
        outputDir,
        baseName,
        prompt,
        taskId
      );
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, files.length) }, () => worker())
  );

  logger.step('生成分段短视频打点', 'complete', taskId);
  logger.success(`已生成 ${outputFiles.length} 个分段打点文件`, taskId);
  return outputFiles;
};

const mergeClips = (inputDir, outputPath, taskId = null) => {
  logger.step('合并短视频打点', 'start', taskId);

  const files = listPartFiles(inputDir, PART_MD_RE);

  if (files.length === 0) {
    logger.error('找不到分段短视频打点文件', taskId);
    throw new Error('找不到分段短视频打点文件');
  }

  logger.info(`读取 ${files.length} 个分段打点文件`, taskId);

  const sections = files.map((file) => {
    const partMatch = file.match(PART_MD_RE);
    const label = partMatch ? `part${partMatch[1]}` : file;
    const content = fs.readFileSync(path.join(inputDir, file), 'utf8').trim();
    return `## ${label}\n\n${content}`;
  });

  const finalContent = `# 短视频打点\n\n${sections.join('\n\n---\n\n')}\n`;

  ensureDir(path.dirname(outputPath));
  fs.writeFileSync(outputPath, finalContent, 'utf8');

  logger.step('合并短视频打点', 'complete', taskId);
  logger.success(`已保存: ${outputPath}`, taskId);
  return outputPath;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const [first, second, third] = args;

  const printUsage = () => {
    console.log('用法:');
    console.log('  node 12_gen_clips.js <两两合并字幕目录> <分段打点输出目录>');
    console.log('  node 12_gen_clips.js merge <分段打点目录> <合并输出文件>');
  };

  if (!first) {
    printUsage();
    process.exit(1);
  }

  if (first === 'merge') {
    if (!second || !third) {
      printUsage();
      process.exit(1);
    }

    try {
      const outputFile = mergeClips(second, third);
      console.log(`合并打点文件: ${outputFile}`);
      process.exit(0);
    } catch (err) {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    }
  } else {
    if (!second) {
      printUsage();
      process.exit(1);
    }

    generateClipsParts(first, second)
      .then((files) => {
        console.log(`已生成 ${files.length} 个分段打点文件`);
        process.exit(0);
      })
      .catch((err) => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  }
}

module.exports = {
  generateClipsParts,
  mergeClips
};
