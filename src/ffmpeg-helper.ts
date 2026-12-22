import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import util from 'node:util';

export const getMp4Codec = async (filePath: string): Promise<string> => {
  const { stdout } = await util.promisify(execFile)('ffprobe', [
    ...['-v', 'error'],
    ...['-select_streams', 'v:0'],
    ...['-show_entries', 'stream=codec_name'],
    ...['-of', 'default=noprint_wrappers=1:nokey=1'],
    filePath,
  ]);
  return stdout.trim();
};

export const getH265Path = (filePath: string) => {
  const { dir, name } = path.parse(filePath);
  return path.join(dir, `${name}_h265.mp4`);
};

export const reencodeMp4ToH265 = async (filePath: string) => {
  console.log(`Starting reencoding of ${filePath}...`);
  const outputPath = getH265Path(filePath);
  // renamed once complete, so an interrupted run never leaves a broken _h265.mp4
  const partialPath = `${outputPath}.partial`;
  const ffmpeg = spawn(
    'ffmpeg',
    [
      // -y: overwrite the .partial file of an interrupted run
      ...['-y', '-v', 'error'],
      ...['-i', filePath],
      ...['-c:v', 'libx265', '-crf', '24', '-preset', 'slow'],
      ...['-c:a', 'aac', '-b:a', '128k'],
      ...['-tag:v', 'hvc1'],
      ...['-map_metadata', '0', '-movflags', 'use_metadata_tags'],
      ...['-f', 'mp4', partialPath],
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] }
  );
  const [exitCode] = await once(ffmpeg, 'close');
  if (exitCode !== 0) {
    throw new Error(`ffmpeg failed to reencode ${filePath}`);
  }
  await rename(partialPath, outputPath);

  console.log(`Reencoding of ${filePath} done.`);
};
