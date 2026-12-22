import { ExifDateTime, type Tags } from 'exiftool-vendored';

// ExifTool often reports no error for damaged files, but every photo straight
// from the camera has a capture date, so a missing one means unreadable.
export const isUnreadable = (metadata: Tags) =>
  !!metadata.errors?.length ||
  !(metadata.DateTimeOriginal instanceof ExifDateTime);
