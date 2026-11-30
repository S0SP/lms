import { type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { canAccessCourse, resolveCourseIdFromResource } from '@/lib/authz';
import { db } from '@/lib/drizzle';
import { learnerContentProgress, contentResources, contentSections } from '@/db/schema';
import { eq, and } from 'drizzle-orm';

type Params = { params: Promise<{ id: string }> };

const updateProgressSchema = z.object({
  resourceId: z.string().uuid(),
  progressPct: z.number().min(0).max(100),
  lastPositionSeconds: z.number().int().min(0).optional(),
  completed: z.boolean().optional(),
});

// POST /api/v1/courses/[id]/progress
export async function POST(req: NextRequest, { params }: Params) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  const { id: courseId } = await params;
  const learnerId = session.user.id;
  const role = (session.user as any).role as string;

  const allowed = await canAccessCourse(learnerId, role, courseId);
  if (!allowed) return apiError('Forbidden', 403);

  const body = await req.json();
  const parsed = updateProgressSchema.safeParse(body);
  if (!parsed.success) return apiError(parsed.error.message, 400);

  const { resourceId, progressPct, lastPositionSeconds, completed } = parsed.data;

  const resourceCourseId = await resolveCourseIdFromResource(resourceId);
  if (!resourceCourseId || resourceCourseId !== courseId) {
    return apiError('Resource not found in this course', 404);
  }

  try {
    // Check if progress row already exists
    const [existing] = await db
      .select()
      .from(learnerContentProgress)
      .where(
        and(
          eq(learnerContentProgress.resourceId, resourceId),
          eq(learnerContentProgress.learnerId, learnerId)
        )
      )
      .limit(1);

    const isDone = completed || progressPct >= 95;
    const completedAt = isDone ? (existing?.completedAt || new Date()) : null;

    let result;
    if (existing) {
      const [updated] = await db
        .update(learnerContentProgress)
        .set({
          progressPct: progressPct.toFixed(2),
          lastPositionSeconds: lastPositionSeconds ?? existing.lastPositionSeconds,
          completedAt,
          updatedAt: new Date(),
        })
        .where(eq(learnerContentProgress.id, existing.id))
        .returning();
      result = updated;
    } else {
      const [inserted] = await db
        .insert(learnerContentProgress)
        .values({
          resourceId,
          learnerId,
          progressPct: progressPct.toFixed(2),
          lastPositionSeconds: lastPositionSeconds ?? 0,
          completedAt,
        })
        .returning();
      result = inserted;
    }

    return apiSuccess(result);
  } catch (err: any) {
    console.error('Error updating content progress:', err);
    return apiError(err.message || 'Failed to update progress', 500);
  }
}

// GET /api/v1/courses/[id]/progress
export async function GET(req: NextRequest, { params }: Params) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  const { id: courseId } = await params;
  const learnerId = session.user.id;
  const role = (session.user as any).role as string;

  const allowed = await canAccessCourse(learnerId, role, courseId);
  if (!allowed) return apiError('Forbidden', 403);

  try {
    const progressRecords = await db
      .select({
        id: learnerContentProgress.id,
        resourceId: learnerContentProgress.resourceId,
        progressPct: learnerContentProgress.progressPct,
        lastPositionSeconds: learnerContentProgress.lastPositionSeconds,
        completedAt: learnerContentProgress.completedAt,
      })
      .from(learnerContentProgress)
      .innerJoin(contentResources, eq(learnerContentProgress.resourceId, contentResources.id))
      .innerJoin(contentSections, eq(contentResources.sectionId, contentSections.id))
      .where(
        and(
          eq(learnerContentProgress.learnerId, learnerId),
          eq(contentSections.courseId, courseId)
        )
      );

    return apiSuccess(progressRecords);
  } catch (err: any) {
    return apiError('Failed to fetch progress', 500);
  }
}
