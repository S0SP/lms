import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { db } from '@/lib/drizzle';
import { notificationLog } from '@/db/schema/notifications';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

// GET /api/v1/notifications — fetch in-app notifications for the current user
export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator', 'learner', 'parent']);
  if (error) return error;

  try {
    const userId = session!.user!.id as string;
    const { searchParams } = new URL(req.url);
    const unreadOnly = searchParams.get('unread') === 'true';
    const rawLimit = Number.parseInt(searchParams.get('limit') ?? '30', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, rawLimit)) : 30;

    const [items, [unreadRow]] = await Promise.all([
      db
        .select()
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.userId, userId),
            eq(notificationLog.channel, 'in_app'),
            unreadOnly ? isNull(notificationLog.readAt) : undefined,
          ),
        )
        .orderBy(desc(notificationLog.createdAt))
        .limit(limit),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.userId, userId),
            eq(notificationLog.channel, 'in_app'),
            isNull(notificationLog.readAt),
          ),
        ),
    ]);

    const unreadCount = unreadRow?.count ?? 0;

    return apiSuccess({ items, unreadCount });
  } catch (err: any) {
    console.error('[notifications] Failed to fetch notifications:', err);
    return apiError(err.message || 'Failed to fetch notifications', 500);
  }
}

// PATCH /api/v1/notifications — mark all as read
export async function PATCH(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator', 'learner', 'parent']);
  if (error) return error;

  try {
    const userId = session!.user!.id as string;
    const now = new Date();

    await db
      .update(notificationLog)
      .set({ readAt: now })
      .where(
        and(
          eq(notificationLog.userId, userId),
          eq(notificationLog.channel, 'in_app'),
          isNull(notificationLog.readAt),
        ),
      );

    return apiSuccess({ ok: true });
  } catch (err: any) {
    console.error('[notifications] Failed to mark notifications as read:', err);
    return apiError(err.message || 'Failed to mark notifications as read', 500);
  }
}
