import sharp from 'sharp';
import ffmpeg from 'fluent-ffmpeg';
import fs from 'fs-extra';
import path from 'node:path';
import os from 'node:os';
import cliProgress from 'cli-progress';
import pLimit from 'p-limit';

/**
 * DIRECTORIES
 */
const INPUT_DIR = path.resolve(import.meta.dirname, "../../../../Pic+doc/Shiv- Ratri-2025");
const OUTPUT_DIR = path.resolve(import.meta.dirname, "../../../../Pic+doc/Shiv- Ratri-2025-compressed");

/**
 * CPU CONFIG
 */
const CPU_CORES = os.cpus().length;

const IMAGE_CONCURRENCY = Math.max(
  2,
  Math.floor(CPU_CORES * 0.5)
);

const VIDEO_CONCURRENCY = Math.max(
  1,
  Math.floor(CPU_CORES * 0.3)
);

/**
 * SHARP THREAD CONFIG
 */
sharp.concurrency(CPU_CORES);

/**
 * IMAGE SETTINGS
 */
const IMAGE_SETTINGS = {
  MAX_WIDTH: 1920,
  INITIAL_QUALITY: 78,
  MIN_SIZE_KB: 50,
  MAX_SIZE_KB: 200,
  WEBP_EFFORT: 6
} as const;

/**
 * VIDEO SETTINGS
 */
const VIDEO_SETTINGS = {
  WIDTH: 1280,
  CRF: 30,
  PRESET: 'medium',
  AUDIO_BITRATE: '96k'
} as const;

/**
 * FILE TYPES
 */
const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.avif',
  '.heic'
]);

const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.webm',
  '.m4v'
]);

type ProcessResult = {
  original: string;
  output: string;
  sizeKB: number;
};

/**
 * GET ALL MEDIA FILES
 */
async function getAllMedia(
  dir: string
): Promise<string[]> {
  const entries = await fs.readdir(dir, {
    withFileTypes: true
  });

  const files = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        return getAllMedia(fullPath);
      }

      const ext = path.extname(entry.name).toLowerCase();

      if (
        IMAGE_EXTENSIONS.has(ext) ||
        VIDEO_EXTENSIONS.has(ext)
      ) {
        return [fullPath];
      }

      return [];
    })
  );

  return files.flat();
}

/**
 * IMAGE OPTIMIZER
 */
async function optimizeImage(
  filePath: string
): Promise<ProcessResult> {
  const relativePath = path.relative(INPUT_DIR, filePath);

  const outputPath = path.join(
    OUTPUT_DIR,
    relativePath.replace(path.extname(relativePath), '.webp')
  );

  await fs.ensureDir(path.dirname(outputPath));

  const image = sharp(filePath)
    .rotate()
    .resize({
      width: IMAGE_SETTINGS.MAX_WIDTH,
      withoutEnlargement: true,
      fit: 'inside'
    });

  let quality = IMAGE_SETTINGS.INITIAL_QUALITY;

  let buffer: Buffer = Buffer.alloc(0);

  for (let i = 0; i < 6; i++) {
    buffer = await image
      .clone()
      .webp({
        quality,
        effort: IMAGE_SETTINGS.WEBP_EFFORT,
        smartSubsample: true
      })
      .toBuffer();

    const sizeKB = buffer.length / 1024;

    if (sizeKB > IMAGE_SETTINGS.MAX_SIZE_KB) {
      quality -= 5;
      continue;
    }

    if (sizeKB < IMAGE_SETTINGS.MIN_SIZE_KB) {
      quality += 3;
      continue;
    }

    break;
  }

  await fs.writeFile(outputPath, buffer);

  return {
    original: filePath,
    output: outputPath,
    sizeKB: Number(
      (buffer.length / 1024).toFixed(1)
    )
  };
}

/**
 * VIDEO OPTIMIZER
 */
async function optimizeVideo(
  filePath: string
): Promise<ProcessResult> {
  const relativePath = path.relative(INPUT_DIR, filePath);

  const outputPath = path.join(
    OUTPUT_DIR,
    relativePath.replace(path.extname(relativePath), '.mp4')
  );

  await fs.ensureDir(path.dirname(outputPath));

  return new Promise((resolve, reject) => {
    ffmpeg(filePath)
      .videoCodec('libx264')
      .audioCodec('aac')
      .outputOptions([
        `-crf ${VIDEO_SETTINGS.CRF}`,
        `-preset ${VIDEO_SETTINGS.PRESET}`,
        '-movflags +faststart',
        '-pix_fmt yuv420p'
      ])
      .audioBitrate(VIDEO_SETTINGS.AUDIO_BITRATE)
      .size(`${VIDEO_SETTINGS.WIDTH}x?`)
      .on('end', async () => {
        const stats = await fs.stat(outputPath);

        resolve({
          original: filePath,
          output: outputPath,
          sizeKB: Number(
            (stats.size / 1024).toFixed(1)
          )
        });
      })
      .on('error', reject)
      .save(outputPath);
  });
}

/**
 * MAIN
 */
async function main(): Promise<void> {
  // Validate input directory
  if (!(await fs.pathExists(INPUT_DIR))) {
    console.error(`Error: Input directory does not exist: ${INPUT_DIR}`);
    process.exit(1);
  }

  const inputStat = await fs.stat(INPUT_DIR);
  if (!inputStat.isDirectory()) {
    console.error(`Error: Input path is not a directory: ${INPUT_DIR}`);
    process.exit(1);
  }

  // Ensure output directory exists (creates it if missing)
  await fs.ensureDir(OUTPUT_DIR);

  const mediaFiles = await getAllMedia(INPUT_DIR);

  if (mediaFiles.length === 0) {
    console.log('No media files found.');
    return;
  }

  console.log(`
========================================
MEDIA OPTIMIZER
========================================

CPU Cores: ${CPU_CORES}
Image Concurrency: ${IMAGE_CONCURRENCY}
Video Concurrency: ${VIDEO_CONCURRENCY}

Found ${mediaFiles.length} media files
`);

  const progressBar = new cliProgress.SingleBar(
    {
      format:
        'Processing [{bar}] {percentage}% | {value}/{total}'
    },
    cliProgress.Presets.shades_classic
  );

  progressBar.start(mediaFiles.length, 0);

  const imageLimit = pLimit(IMAGE_CONCURRENCY);
  const videoLimit = pLimit(VIDEO_CONCURRENCY);

  const tasks = mediaFiles.map((file) => {
    const ext = path.extname(file).toLowerCase();

    if (IMAGE_EXTENSIONS.has(ext)) {
      return imageLimit(async () => {
        try {
          const result = await optimizeImage(file);

          console.log(
            `🖼 ${path.basename(file)} → ${result.sizeKB} KB`
          );

          progressBar.increment();

          return result;
        } catch (error) {
          console.error(`✗ Failed image: ${file}`);
          progressBar.increment();
          return null;
        }
      });
    }

    return videoLimit(async () => {
      try {
        const result = await optimizeVideo(file);

        console.log(
          `🎥 ${path.basename(file)} → ${(
            result.sizeKB / 1024
          ).toFixed(2)} MB`
        );

        progressBar.increment();

        return result;
      } catch (error) {
        console.error(`✗ Failed video: ${file}`);
        progressBar.increment();
        return null;
      }
    });
  });

  const results = (
    await Promise.all(tasks)
  ).filter(Boolean) as ProcessResult[];

  progressBar.stop();

  const totalSizeMB =
    results.reduce((sum, item) => sum + item.sizeKB, 0) /
    1024;

  console.log(`
========================================
DONE
========================================

Optimized Files: ${results.length}
Final Size: ${totalSizeMB.toFixed(2)} MB
`);
}

main().catch(console.error);