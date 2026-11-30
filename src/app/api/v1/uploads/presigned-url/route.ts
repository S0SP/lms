import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { uploadService } from '@/services/uploadService';
import { presignedSchema } from '@/validators/uploadValidator';

// POST /api/v1/uploads/presigned-url
// Returns a signed PUT URL. Client uploads directly to S3/R2 — server never touches the bytes.
export async function POST(req: NextRequest) {
  const { error } = await requireAuth();
  if (error) return error;

  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return apiError('Invalid JSON body', 400);
    }

    const parsed = presignedSchema.safeParse(body);
    if (!parsed.success) {
      return apiError(parsed.error.issues[0]?.message || parsed.error.message, 422);
    }

    const { fileName, contentType, folder, fileSize } = parsed.data;
    const result = await uploadService.generatePresignedUrl(
      fileName,
      contentType,
      folder,
      fileSize,
    );

    return apiSuccess(result);
  } catch (err: unknown) {
    console.error('[uploads/presigned-url] Error generating presigned URL:', err);
    return apiError('Failed to generate upload URL', 500);
  }
}
