import { z } from 'zod';

export const MAX_UPLOAD_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  // Images
  'png',
  'jpg',
  'jpeg',
  'webp',
  // Documents
  'pdf',
  'doc',
  'docx',
  'txt',
  'csv',
  'xlsx',
  'pptx',
  // Audio / Video
  'mp3',
  'mp4',
  'webm',
]);

export const BLOCKED_UPLOAD_EXTENSIONS = new Set([
  'html',
  'htm',
  'svg',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'exe',
  'sh',
  'bash',
  'bat',
  'cmd',
  'ps1',
  'php',
  'py',
  'rb',
  'pl',
  'dll',
  'msi',
]);

export const ALLOWED_CONTENT_TYPES = new Set([
  // Images
  'image/png',
  'image/jpeg',
  'image/webp',
  // Documents
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  // Audio / Video
  'audio/mpeg',
  'audio/mp3',
  'video/mp4',
  'video/webm',
  'audio/webm',
]);

export function extractFileExtension(fileNameOrKey: string): string {
  const base = fileNameOrKey.split('/').pop()?.split('\\').pop() ?? '';
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return base.slice(idx + 1).toLowerCase();
}

export function isAllowedUploadExtension(fileNameOrKey: string): boolean {
  const ext = extractFileExtension(fileNameOrKey);
  if (!ext || BLOCKED_UPLOAD_EXTENSIONS.has(ext)) return false;
  return ALLOWED_UPLOAD_EXTENSIONS.has(ext);
}

export const presignedSchema = z.object({
  fileName: z
    .string()
    .min(1)
    .max(255)
    .refine((name) => !name.includes('..') && !name.includes('/') && !name.includes('\\'), {
      message: 'Invalid file name',
    })
    .refine(isAllowedUploadExtension, {
      message:
        'Unsupported or blocked file extension. Allowed: png, jpg, jpeg, webp, pdf, doc, docx, txt, csv, xlsx, pptx, mp3, mp4, webm.',
    }),
  contentType: z
    .string()
    .min(1)
    .transform((v) => v.split(';')[0].trim().toLowerCase())
    .refine((ct) => ALLOWED_CONTENT_TYPES.has(ct), {
      message: 'Unsupported or unsafe contentType.',
    }),
  folder: z.enum([
    'avatars',
    'course-thumbnails',
    'submission-files',
    'report-pdfs',
    'resources',
    'chat',
  ]),
  fileSize: z.number().int().positive().max(MAX_UPLOAD_SIZE_BYTES).optional(),
});
