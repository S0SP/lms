import { type NextRequest, NextResponse } from 'next/server';
import { and, arrayContains, eq } from 'drizzle-orm';
import { requireAuth, apiError } from '@/lib/api';
import { config } from '@/config/unifiedConfig';
import { db } from '@/lib/drizzle';
import { assessmentSubmissions } from '@/db/schema';
import { uploadService } from '@/services/uploadService';

const ALLOWED_UPLOAD_FOLDERS = [
  'avatars/',
  'course-thumbnails/',
  'submission-files/',
  'report-pdfs/',
  'resources/',
  'chat/',
] as const;

// GET /api/v1/uploads/download?key=...
// Authenticates the caller, validates the object key, enforces submission-file access control,
// and redirects to (or returns) a signed S3/R2/MinIO GET URL or local /uploads/ path.
export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const key = searchParams.get('key')?.trim() ?? '';
  const format = searchParams.get('format');

  if (
    !key ||
    key.includes('..') ||
    key.includes('\\') ||
    key.startsWith('/') ||
    !ALLOWED_UPLOAD_FOLDERS.some((folder) => key.startsWith(folder))
  ) {
    return apiError('Invalid or disallowed file key', 400);
  }

  if (key.startsWith('submission-files/')) {
    const userRole = (session.user as { role?: string } | undefined)?.role;
    const userId = session.user?.id;
    const isPrivileged =
      userRole === 'owner' || userRole === 'admin' || userRole === 'educator';

    if (!isPrivileged) {
      if (!userId) {
        return apiError('Forbidden', 403);
      }

      const [ownedSubmission] = await db
        .select({ id: assessmentSubmissions.id })
        .from(assessmentSubmissions)
        .where(
          and(
            eq(assessmentSubmissions.learnerId, userId),
            arrayContains(assessmentSubmissions.fileR2Keys, [key]),
          ),
        )
        .limit(1);

      if (!ownedSubmission) {
        return apiError('Forbidden', 403);
      }
    }
  }

  try {
    if (config.storage.enabled) {
      const signedUrl = await uploadService.getSignedDownloadUrl(key);
      if (format === 'json') {
        return NextResponse.json({ url: signedUrl });
      }
      return NextResponse.redirect(signedUrl);
    }

    const localUrl = `/uploads/${key}`;
    if (format === 'json') {
      return NextResponse.json({ url: localUrl });
    }
    return NextResponse.redirect(new URL(localUrl, req.url));
  } catch (err: unknown) {
    console.error('[uploads/download] Error generating download URL:', err);
    return apiError('Failed to generate download URL', 500);
  }
}
