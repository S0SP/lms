import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { creditService } from '@/services/creditService';
import { adjustCreditSchema } from '@/validators/creditValidator';
import { db } from '@/lib/drizzle';
import { parentProfiles, courseEducators } from '@/db/schema';
import { eq, and } from 'drizzle-orm';

export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator', 'learner', 'parent']);
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  const { searchParams } = new URL(req.url);
  const courseId = searchParams.get('courseId');
  const learnerId = searchParams.get('learnerId');

  if (!courseId) {
    return apiError('courseId is required', 400);
  }

  const role = (session.user as any).role as string;
  const userId = session.user.id as string;

  if (role === 'learner') {
    if (!learnerId || learnerId !== userId) {
      return apiError('Forbidden', 403);
    }
  } else if (role === 'parent') {
    if (!learnerId) {
      return apiError('Forbidden', 403);
    }
    const [parentLink] = await db
      .select({ id: parentProfiles.id })
      .from(parentProfiles)
      .where(and(eq(parentProfiles.userId, userId), eq(parentProfiles.learnerId, learnerId)))
      .limit(1);
    if (!parentLink) {
      return apiError('Forbidden', 403);
    }
  } else if (role === 'educator') {
    const [assignment] = await db
      .select({ id: courseEducators.id })
      .from(courseEducators)
      .where(and(eq(courseEducators.courseId, courseId), eq(courseEducators.educatorId, userId)))
      .limit(1);
    if (!assignment) {
      return apiError('Forbidden', 403);
    }
  }

  if (!learnerId) {
    return apiSuccess({
      credit: { total: 0, consumed: 0, remaining: 0 },
      history: [],
    });
  }

  const includeHistory = searchParams.get('history') === 'true';

  const credit = await creditService.getLearnerCourseCredit(courseId, learnerId);
  let history: any[] = [];
  if (includeHistory) {
    history = await creditService.getCreditHistory(courseId, learnerId);
  }

  return apiSuccess({
    credit: credit ?? null,
    history,
  });
}


export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin']);
  if (error) return error;

  try {
    const body = await req.json();
    const parsed = adjustCreditSchema.safeParse(body);
    if (!parsed.success) {
      const errorMsg = parsed.error.issues?.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ') || 'Validation error';
      return apiError(errorMsg, 400);
    }

    const adminId = session!.user!.id as string;
    const updated = await creditService.adjustCredit(parsed.data, adminId);

    return apiSuccess(updated);
  } catch (err: any) {
    console.error('[credits] POST error:', err);
    return apiError(err.message || 'Failed to adjust credits', 500);
  }
}
