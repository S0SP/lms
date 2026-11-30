import { NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError, parseBody } from '@/lib/api';
import { getOrCreateDirectThread, listThreadsForUser } from '@/repositories/chatRepository';
import { z } from 'zod';

const createThreadSchema = z.object({
  recipientId: z.string().uuid('Valid recipient user ID is required'),
});

export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  try {
    const { searchParams } = new URL(req.url);
    const rawLimit = Number.parseInt(searchParams.get('limit') || '50', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 50;

    const threads = await listThreadsForUser(session.user.id, { limit });
    return apiSuccess(threads);
  } catch (err: any) {
    console.error('Failed to list chat threads:', err);
    return apiError(err.message || 'Failed to list chat threads', 500);
  }
}

export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  const { data, error: parseError } = await parseBody(req, createThreadSchema);
  if (parseError || !data) return parseError || apiError('Invalid request body', 400);

  try {
    const result = await getOrCreateDirectThread(session.user.id, data.recipientId);
    return apiSuccess(result, undefined, result.isNew ? 201 : 200);
  } catch (err: any) {
    console.error('Failed to create/get direct thread:', err);
    if (err.message?.includes('Forbidden')) {
      return apiError(err.message, 403);
    }
    if (err.message?.includes('Cannot start')) {
      return apiError(err.message, 400);
    }
    if (err.message?.includes('not found')) {
      return apiError(err.message, 404);
    }
    return apiError(err.message || 'Failed to start chat thread', 500);
  }
}
