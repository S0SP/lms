import { type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { canAccessSession } from '@/lib/authz';
import { db } from '@/lib/drizzle';
import {
  courseEducators,
  courseEnrollments,
  educatorProfiles,
  parentProfiles,
  sessions,
} from '@/db/schema';
import { and, eq, ne, sql } from 'drizzle-orm';

const parentFeedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comments: z.string().max(2000).optional(),
  sessionId: z.string().uuid().optional(),
  educatorId: z.string().uuid().optional(),
  sessionName: z.string().max(200).optional(),
});

export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth(['parent', 'owner', 'admin']);
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  try {
    const body = await req.json();
    const parsed = parentFeedbackSchema.safeParse(body);
    if (!parsed.success) return apiError(parsed.error.message, 400);

    const { rating, comments, sessionId, educatorId } = parsed.data;
    const userId = session.user.id;
    const role = (session.user as { role?: string }).role ?? '';
    const parentName = session.user.name || 'Parent';

    let targetEducatorId = educatorId;

    if (sessionId) {
      const [sessionRow] = await db
        .select({ id: sessions.id, educatorId: sessions.educatorId })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .limit(1);

      if (!sessionRow) {
        return apiError('Session not found', 404);
      }

      if (role === 'parent') {
        const hasAccess = await canAccessSession(userId, role, sessionId);
        if (!hasAccess) {
          return apiError('Forbidden: you do not have access to this session', 403);
        }
      }

      if (targetEducatorId && targetEducatorId !== sessionRow.educatorId) {
        return apiError('Educator does not match the specified session', 400);
      }

      targetEducatorId = targetEducatorId ?? sessionRow.educatorId;
    } else if (targetEducatorId) {
      if (role === 'parent') {
        const [linkage] = await db
          .select({ id: courseEducators.id })
          .from(parentProfiles)
          .innerJoin(courseEnrollments, eq(parentProfiles.learnerId, courseEnrollments.learnerId))
          .innerJoin(courseEducators, eq(courseEnrollments.courseId, courseEducators.courseId))
          .where(
            and(
              eq(parentProfiles.userId, userId),
              eq(courseEducators.educatorId, targetEducatorId),
              ne(courseEnrollments.status, 'cancelled'),
            ),
          )
          .limit(1);

        if (!linkage) {
          return apiError('Forbidden: educator is not associated with your linked learner', 403);
        }
      }
    } else {
      return apiError('educatorId or sessionId is required', 400);
    }

    const newReview = {
      id: `rev_${Date.now()}`,
      studentName: parentName,
      rating,
      comment: comments || 'Positive parent evaluation',
      date: new Date().toISOString(),
    };

    const updated = await db.transaction(async (tx) => {
      return await tx
        .update(educatorProfiles)
        .set({
          reviews: sql`coalesce(${educatorProfiles.reviews}, '[]'::jsonb) || ${JSON.stringify([newReview])}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(educatorProfiles.userId, targetEducatorId!))
        .returning({ userId: educatorProfiles.userId });
    });

    if (updated.length === 0) {
      return apiError('Educator profile not found', 404);
    }

    return apiSuccess(
      {
        message: 'Feedback submitted successfully',
        feedback: {
          rating,
          comments,
          submittedAt: new Date(),
          parentName,
        },
      },
      undefined,
      201,
    );
  } catch (err: any) {
    console.error('Failed to submit parent feedback:', err);
    return apiError(err.message || 'Failed to submit feedback', 500);
  }
}
