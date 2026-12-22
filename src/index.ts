import { confirm } from '@inquirer/prompts';
import chalk from 'chalk';
import { Command } from 'commander';
import { ExifDateTime, exiftool } from 'exiftool-vendored';
import { existsSync } from 'fs';
import { unlink } from 'fs/promises';
import path from 'path';
import { exit } from 'process';
import { isUnreadable } from './exif-helper';
import { getH265Path, getMp4Codec, reencodeMp4ToH265 } from './ffmpeg-helper';
import {
  getDirectorySize,
  getFilesByExtension,
  getFilesByPrefix,
  getRawsWithoutEdits,
  getSubdirectories,
} from './fs-helper';
import { version } from './version';

const program = new Command();
program.version(version);

program
  .command('clean')
  .argument('dir', 'Directory to clean up')
  .description(
    'Clean up RAW files from a directory where no exported JPEGs exist'
  )
  .option(
    '-e, --export-dir-name <name>',
    'Name of a subdirectory with exported JPEGs',
    'Export'
  )
  .option(
    '-d, --export-date-prefix',
    'Whether or not the exports are prefixed with a date (e.g. YYYYMMDD-raw_filename.jpg)'
  )
  .option('-r, --type-raw <ext>', 'Extension of RAW files', 'ARW')
  .option('-t, --type-edited <ext>', 'Extension of edited files', 'jpg')
  .action(
    async (
      dir: string,
      options: {
        exportDirName: string;
        exportDatePrefix?: boolean;
        typeRaw: string;
        typeEdited: string;
      }
    ) => {
      const rawDir = path.normalize(dir);
      const exportDir = path.join(rawDir, options.exportDirName);

      // check for ._ files
      const rawDirDotFiles = await getFilesByPrefix(rawDir, '._');
      if (rawDirDotFiles.length > 0) {
        console.error(
          `There are ${rawDirDotFiles.length} ._ files in the RAW directory. Please remove them before running this command.`
        );
        exit(1);
      }
      const exportDirDotFiles = await getFilesByPrefix(exportDir, '._');
      if (exportDirDotFiles.length > 0) {
        console.error(
          `There are ${exportDirDotFiles.length} ._ files in the export directory. Please remove them before running this command.`
        );
        exit(1);
      }

      let editedFiles: string[] = [];
      try {
        editedFiles = await getFilesByExtension(exportDir, options.typeEdited);
      } catch {
        console.error(
          `Could not read export directory: ${exportDir}. Make sure it exists or consider using the --export-dir-name <name> option.`
        );
        exit(1);
      }
      // check that the edited files are named correctly (YYYYMMDD-raw_filename.jpg)
      if (options.exportDatePrefix) {
        const datePattern = /^\d{8}-/; // e.g. 20210814-
        const invalidFiles = editedFiles.filter(
          editedFile => !datePattern.test(editedFile)
        );
        if (invalidFiles.length > 0) {
          console.error(
            `There are ${invalidFiles.length} files in the export directory that do not have the expected date prefix. Check the files and try with the --export-date-prefix option again.`
          );
          exit(1);
        }
      }

      let rawFiles: string[] = [];
      try {
        rawFiles = await getFilesByExtension(rawDir, options.typeRaw);
      } catch {
        console.error(`Could not read RAW directory: ${rawDir}.`);
        exit(1);
      }

      const rawsWithoutEdits = getRawsWithoutEdits(
        rawFiles,
        editedFiles,
        options.exportDatePrefix
      );

      console.log(`${rawFiles.length} raw files (*.${options.typeRaw})`);
      console.log(
        `${editedFiles.length} edited files (*.${options.typeEdited})`
      );
      console.log(`=> ${rawsWithoutEdits.length} raw files with no edits`);
      console.log(``);

      if (rawsWithoutEdits.length === 0) {
        console.log('Nothing to clean up.');
        exit(0);
      }

      const showPreview = await confirm({
        message: `Do you want to see a preview of which files will be deleted?`,
        default: false,
      });
      if (showPreview) {
        for (const rawFile of rawFiles) {
          const willBeDeleted = rawsWithoutEdits.includes(rawFile);
          console.log(`${willBeDeleted ? '❌' : '  '} ${rawFile}`);
        }
        console.log(``);
      }

      const isDeleteConfirmed = await confirm({
        message: `Do you want to delete ${rawsWithoutEdits.length} files (${(rawsWithoutEdits.length / rawFiles.length) * 100}%) and keep ${rawFiles.length - rawsWithoutEdits.length}?`,
        default: false,
      });
      if (!isDeleteConfirmed) {
        console.log('Aborting...');
        exit(0);
      }
      // delete files
      console.log('Deleting files...');
      for (const rawFileWithoutEdit of rawsWithoutEdits) {
        const filePath = path.join(rawDir, rawFileWithoutEdit);
        await unlink(filePath);
        console.log(`Deleted ${filePath}`);
      }

      console.log('');
      console.log('Done!');
    }
  );

program
  .command('clean:fuji')
  .argument('dir', 'Directory to clean up')
  .description(
    'Specialized cleanup for my Fuji X100VI flow. On camera rated JPEGs & RAFs are kept, while the rest is deleted.'
  )
  .action(async (dir: string) => {
    const fujiDir = path.normalize(dir);
    const rafFiles = await getFilesByExtension(fujiDir, 'RAF');
    const jpgFiles = await getFilesByExtension(fujiDir, 'jpg');

    const filesWithMetadata = (
      await Promise.all(
        [...rafFiles, ...jpgFiles].map(async (file, index, all) => {
          const exifMetadata = await exiftool.read(path.join(fujiDir, file));
          console.log(
            `Fetching EXIF metadata from ${file} (${Math.round(((index + 1) / all.length) * 100)}%) ...`
          );
          const isUnrated = !exifMetadata.Rating || exifMetadata.Rating < 1;
          const unreadable = isUnrated && isUnreadable(exifMetadata);
          return {
            file,
            exifMetadata,
            unreadable,
            markedForDeletion: isUnrated && !unreadable,
          };
        })
      )
    ).sort((a, b) => a.file.localeCompare(b.file));

    const unreadableFiles = filesWithMetadata.filter(f => f.unreadable);
    for (const {
      file,
      exifMetadata,
      unreadable,
      markedForDeletion,
    } of filesWithMetadata) {
      if (unreadable) continue; // listed separately below
      const fileName = path.basename(file);
      const rating = exifMetadata.Rating || 0;
      const shotAt =
        exifMetadata.DateTimeOriginal instanceof ExifDateTime
          ? exifMetadata.DateTimeOriginal.toDate()
          : null;
      const log = `${fileName}: 📸 ${
        shotAt?.toLocaleDateString('de-DE', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }) || 'no date'
      } Rating: ${rating} / 5 ${'⭐'.repeat(rating)}`;
      if (markedForDeletion) {
        console.log(chalk.red(`${log}`));
      } else {
        console.log(chalk.green(`${log}`));
      }
    }

    if (unreadableFiles.length > 0) {
      console.log(
        chalk.yellow(
          `\n⚠️  Keeping ${unreadableFiles.length} files that could not be read:`
        )
      );
      for (const { file } of unreadableFiles) {
        console.log(chalk.yellow(`  - ${file}`));
      }
    }

    // promt user to confirm deletion of unmarked files
    const filesToDelete = filesWithMetadata.filter(f => f.markedForDeletion);
    console.log('');
    const isDeleteConfirmed = await confirm({
      message: `Do you want to delete ${filesToDelete.length} files (${(filesToDelete.length / filesWithMetadata.length) * 100}% of ${filesWithMetadata.length} total files, see marked red)?`,
      default: false,
    });
    if (!isDeleteConfirmed) {
      console.log('Aborting...');
      exit(0);
    }
    for (const { file } of filesToDelete) {
      const filePath = path.join(fujiDir, file);
      await unlink(filePath);
      console.log(`🗑️ ${file} deleted`);
    }

    exit(0);
  });

program
  .command('encode')
  .argument('dir', 'Directory to check for MP4 files')
  .description(
    'Check MP4 files in a directory for H.264 codec and reencode them to H.265'
  )
  .option(
    '-c, --concurrency <number>',
    'Number of files to reencode concurrently (ffmpeg jobs)',
    '2'
  )
  .action(
    async (
      dir: string,
      options: {
        concurrency: string;
      }
    ) => {
      const reencodeConcurrencyLimit = parseInt(options.concurrency, 10);
      if (reencodeConcurrencyLimit < 1) {
        console.error(`Invalid concurrency limit: ${options.concurrency}`);
        exit(1);
      }

      // absolute, so ffmpeg can't mistake a file name for an option or protocol
      const videoDir = path.resolve(dir);
      const mp4Files = await getFilesByExtension(videoDir, 'mp4');

      const mp4FilesToReencode: string[] = [];
      for (const mp4File of mp4Files) {
        const filePath = path.join(videoDir, mp4File);
        if (existsSync(getH265Path(filePath))) {
          console.log(
            `Skipping ${mp4File}: ${path.basename(getH265Path(filePath))} already exists. Delete it to reencode again.`
          );
          continue;
        }
        let codec: string;
        try {
          codec = await getMp4Codec(filePath);
        } catch {
          console.error(
            `⚠️  Skipping ${mp4File}: could not be read by ffprobe.`
          );
          process.exitCode = 1;
          continue;
        }
        if (codec === 'h264') {
          mp4FilesToReencode.push(mp4File);
        }
      }

      if (mp4FilesToReencode.length === 0) {
        console.log('No MP4 files to reencode found.');
        console.log('');
        console.log('Done!');
        return;
      }

      console.log(
        `There are ${mp4FilesToReencode.length} MP4 files using H.264 codec that can be reencoded to save disk space.`
      );
      const reencodeMp4 = await confirm({
        message: `Do you want to reencode the MP4 files using H.265?`,
        default: false,
      });
      if (!reencodeMp4) {
        console.log('');
        console.log('Nothing to do.');
        return;
      }

      console.log('Reencoding MP4 files...');
      for (
        let i = 0;
        i < mp4FilesToReencode.length;
        i += reencodeConcurrencyLimit
      ) {
        const batch = mp4FilesToReencode.slice(i, i + reencodeConcurrencyLimit);
        await Promise.all(
          batch.map(async mp4File => {
            try {
              await reencodeMp4ToH265(path.join(videoDir, mp4File));
            } catch (err) {
              console.error(`❌ Error with ${mp4File}:`, err);
              process.exitCode = 1;
            }
          })
        );
      }
    }
  );

program
  .command('fix-gps-metadata')
  .argument('dir', 'Directory to check for GPS metadata in JPEG files')
  .description(
    "Restores missing GPS timestamps by converting the photo's original creation time to UTC and writing it as GPSDateStamp and GPSTimeStamp for accurate timezone handling. Fixes the issue where Lightroom won't write GPSDateStamp and GPSTimeStamp on manually geotagged photos, which can lead to timezone shifts when importing JPEGs into Google Photos."
  )
  .option(
    '-e, --export-dir-name <name>',
    'Name of a subdirectory with exported JPEGs',
    'Export'
  )
  .option('-v, --verbose', 'Enable verbose output / debug mode', false)
  .option('-t, --type-edited <ext>', 'Extension of edited files', 'jpg')
  .action(
    async (
      dir: string,
      options: {
        verbose: boolean;
        exportDirName: string;
        typeEdited: string;
      }
    ) => {
      const updateGpsFromCreationDate = async (filePath: string) => {
        const metadata = await exiftool.read(filePath);
        const dateTimeOriginal = metadata.DateTimeOriginal;

        if (!(dateTimeOriginal instanceof ExifDateTime)) {
          console.warn(
            `⚠️  DateTimeOriginal is not a valid ExifDateTime in ${filePath}`
          );
          return false;
        }

        const hasGpsTime = metadata.GPSTimeStamp || metadata.GPSDateStamp;
        if (hasGpsTime) {
          if (options.verbose) {
            console.log(
              `↩ Skipping file - already has GPS timestamp: ${path.basename(filePath)}`
            );
          }
          return false;
        }

        let utcISOString = dateTimeOriginal.toISOString(); // this is not in UTC yet!
        if (!utcISOString) {
          console.warn(
            `⚠️  Could not convert DateTimeOriginal to ISO string in ${filePath}`
          );
          return false;
        }
        utcISOString = new Date(utcISOString).toISOString(); // convert to UTC
        const [datePart, timePart] = utcISOString.split('T');
        const gpsDateStamp = datePart.replace(/-/g, ':');
        const timeWithoutMs = timePart.split('.')[0];
        if (timeWithoutMs.length !== 8) {
          console.warn(
            `⚠️  Time part is not in the expected format (HH:mm:ss) in ${filePath}`
          );
          return false;
        }

        let shouldWrite = true;
        if (options.verbose) {
          console.log(`📸 ${path.basename(filePath)}`);
          console.log(`→ DateTimeOriginal: ${dateTimeOriginal}`);
          console.log(`→ GPSDateStamp:     ${gpsDateStamp}`);
          console.log(`→ GPSTimeStamp:     ${timeWithoutMs}`);

          shouldWrite = await confirm({
            message: 'Write GPS timestamp to this file?',
            default: true,
          });
        }

        if (!shouldWrite) {
          console.log('⏭️ Skipped.\n');
          return false;
        }

        await exiftool.write(filePath, {
          GPSDateStamp: gpsDateStamp,
          GPSTimeStamp: timeWithoutMs,
        });
        console.log(`🔧 Fixed GPS metadata for ${path.basename(filePath)}`);
        const tmpFilePath = filePath + '_original';
        await unlink(tmpFilePath);
        return true;
      };

      const rawDir = path.normalize(dir);
      const exportDir = path.join(rawDir, options.exportDirName);

      let editedFiles: string[] = [];
      try {
        editedFiles = await getFilesByExtension(exportDir, options.typeEdited);
      } catch {
        console.error(
          `Could not read export directory: ${exportDir}. Make sure it exists or consider using the --export-dir-name <name> option.`
        );
        exit(1);
      }

      if (editedFiles.length === 0) {
        console.log(`No ${options.typeEdited} files found.`);
        exit(0);
      }

      let fixedFilesCount = 0;
      for (const file of editedFiles) {
        const fullPath = path.join(exportDir, file);
        try {
          const wasFixed = await updateGpsFromCreationDate(fullPath);
          if (wasFixed) fixedFilesCount++;
        } catch (err) {
          console.error(`❌ Error with ${file}:`, err);
        }
      }
      console.log(
        fixedFilesCount
          ? `\n✅ Fixed GPS metadata in ${fixedFilesCount} files from ${editedFiles.length} total files.`
          : '\nNo files were fixed. All files already had GPS metadata.'
      );
      await exiftool.end();
    }
  );

program
  .command('analyze')
  .argument(
    'root',
    'Root directory containing image/media album subdirectories'
  )
  .description(
    'Analyze subdirectories for disk usage, RAW files, exports, and cleanability'
  )
  .option(
    '-e, --export-dir-name <name>',
    'Name of a subdirectory with exported JPEGs',
    'Export'
  )
  .option('-r, --type-raw <ext>', 'Extension of RAW files', 'ARW')
  .option('-t, --type-edited <ext>', 'Extension of edited files', 'jpg')
  .option(
    '-s, --sort <field>',
    'Sort by: name, size, or files (sorts by RAW file count)',
    'name'
  )
  .action(
    async (
      root: string,
      options: {
        exportDirName: string;
        typeRaw: string;
        typeEdited: string;
        sort: string;
      }
    ) => {
      const rootDir = path.normalize(root);

      let subdirectories: string[];
      try {
        subdirectories = await getSubdirectories(rootDir);
      } catch {
        console.error(`Could not read root directory: ${rootDir}`);
        exit(1);
      }

      if (subdirectories.length === 0) {
        console.log('No subdirectories found.');
        exit(0);
      }

      interface DirectoryAnalysis {
        name: string;
        totalSize: number;
        rawCount: number;
        exportCount: number;
        previouslyCleaned: boolean;
        warnings: string[];
      }

      const analysisResults: DirectoryAnalysis[] = [];

      // Output configuration information
      console.log(`Analyzing ${subdirectories.length} subdirectories...\n`);
      console.log('Configuration:');
      console.log(`  Root Path:         ${rootDir}`);
      console.log(`  Export Directory:  ${options.exportDirName}/`);
      console.log(`  RAW Extension:     *.${options.typeRaw}`);
      console.log(`  Export Extension:  *.${options.typeEdited}`);
      console.log('');

      for (const subdir of subdirectories) {
        const subdirPath = path.join(rootDir, subdir);
        const exportDir = path.join(subdirPath, options.exportDirName);

        // Get total size
        const totalSize = await getDirectorySize(subdirPath);

        // Get RAW files count
        let rawFiles: string[] = [];
        try {
          rawFiles = await getFilesByExtension(subdirPath, options.typeRaw);
        } catch {
          // Directory doesn't have RAW files or can't be read, skip
        }

        // Get export files count
        let exportFiles: string[] = [];
        let exportDirExists = false;
        try {
          exportFiles = await getFilesByExtension(
            exportDir,
            options.typeEdited
          );
          exportDirExists = true;
        } catch {
          // Export directory doesn't exist or can't be read
        }

        const warnings: string[] = [];

        // Check for alternative export directories if the expected one doesn't exist
        if (!exportDirExists && rawFiles.length > 0) {
          try {
            const subdirsInDir = await getSubdirectories(subdirPath);
            if (subdirsInDir.length > 0) {
              warnings.push(
                `Expected export directory '${options.exportDirName}' not found. Found subdirectories: ${subdirsInDir.join(', ')}`
              );
            } else {
              warnings.push(
                `No subdirectories found (expected export directory '${options.exportDirName}' is missing)`
              );
            }
          } catch {
            // Can't read subdirectories
          }
        }

        // Determine if previously cleaned - check if exports >= RAWs
        let previouslyCleaned = false;
        if (rawFiles.length > 0) {
          if (exportFiles.length >= rawFiles.length) {
            previouslyCleaned = true;
          }
        }

        analysisResults.push({
          name: subdir,
          totalSize,
          rawCount: rawFiles.length,
          exportCount: exportFiles.length,
          previouslyCleaned,
          warnings,
        });
      }

      // Sort results
      switch (options.sort) {
        case 'size':
          analysisResults.sort((a, b) => b.totalSize - a.totalSize);
          break;
        case 'files':
          analysisResults.sort((a, b) => b.rawCount - a.rawCount);
          break;
        case 'name':
        default:
          analysisResults.sort((a, b) => a.name.localeCompare(b.name));
          break;
      }

      // Format size for display
      const formatSize = (bytes: number): string => {
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        let size = bytes;
        let unitIndex = 0;
        while (size >= 1024 && unitIndex < units.length - 1) {
          size /= 1024;
          unitIndex++;
        }
        return `${size.toFixed(2)} ${units[unitIndex]}`;
      };

      console.log('Analysis Results:');
      console.log('─'.repeat(100));
      console.log(
        `${'Directory'.padEnd(30)} | ${'Size'.padEnd(12)} | ${'RAWs'.padEnd(6)} | ${'Exports'.padEnd(8)} | Previously Cleaned`
      );
      console.log('─'.repeat(100));

      for (const result of analysisResults) {
        const displayName =
          result.name.length > 30
            ? result.name.substring(0, 27) + '...'
            : result.name.padEnd(30);
        console.log(
          `${displayName} | ${formatSize(result.totalSize).padEnd(12)} | ${result.rawCount.toString().padEnd(6)} | ${result.exportCount.toString().padEnd(8)} | ${result.previouslyCleaned ? '✅' : '❌'}`
        );
      }

      console.log('─'.repeat(100));
      const totalSize = analysisResults.reduce(
        (sum, r) => sum + r.totalSize,
        0
      );
      const totalRaws = analysisResults.reduce((sum, r) => sum + r.rawCount, 0);
      const totalExports = analysisResults.reduce(
        (sum, r) => sum + r.exportCount,
        0
      );
      console.log(
        `\nTotal: ${analysisResults.length} directories, ${formatSize(totalSize)} disk space, ${totalRaws} RAW files, ${totalExports} exports`
      );

      // Display warnings for directories with issues
      const dirsWithWarnings = analysisResults.filter(
        r => r.warnings.length > 0
      );
      if (dirsWithWarnings.length > 0) {
        console.log('\n⚠️  Warnings:');
        for (const result of dirsWithWarnings) {
          console.log(`\n  ${result.name}:`);
          for (const warning of result.warnings) {
            console.log(`    - ${warning}`);
          }
        }
      }
    }
  );

program.parse(process.argv);
