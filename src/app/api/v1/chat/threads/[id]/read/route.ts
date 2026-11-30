import { NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { markThreadRead, isThreadMember } from '@/repositories/chatRepository';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  try {
    const { id: threadId } = await params;
    if (!UUID_RE.test(threadId)) {
      return apiError('Invalid thread ID', 400);
    }

    const userId = session.user.id;

    const isMember = await isThreadMember(threadId, userId);
    if (!isMember) {
      return apiError('Forbidden: not a thread member', 403);
    }

    await markThreadRead(threadId, userId);
    return apiSuccess({ success: true });
  } catch (err: any) {
    console.error('Failed to mark thread as read:', err);
    return apiError(err.message || 'Failed to mark thread as read', 500);
  }
}
