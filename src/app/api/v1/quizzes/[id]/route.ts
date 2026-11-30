import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { quizService } from '@/services/quizService';
import {
  resolveCourseIdFromResource,
  canAccessCourse,
  canManageCourse,
} from '@/lib/authz';

// GET /api/v1/quizzes/[id]
// Can be called with testId or resourceId
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const { id } = await params;
  if (!id) return apiError('Quiz ID is required', 400);

  const userId = session.user?.id as string;
  const userRole = (session.user as any)?.role as string;
  if (!userId) return apiError('Unauthorized', 401);

  try {
    let quiz = await quizService.getQuiz(id, false, userId);
    if (!quiz) {
      quiz = await quizService.getQuizByResourceId(id, false, userId);
    }

    if (!quiz) return apiError('Quiz not found', 404);

    const courseId = await resolveCourseIdFromResource(quiz.resourceId);
    if (!courseId) return apiError('Quiz not found', 404);

    const hasAccess = await canAccessCourse(userId, userRole || '', courseId);
    if (!hasAccess) return apiError('Forbidden', 403);

    const canManage = await canManageCourse(userId, userRole || '', courseId);
    if (!canManage && !quiz.isPublished) {
      return apiError('Quiz not found or currently revoked', 404);
    }

    if (canManage) {
      const staffQuiz = await quizService.getQuiz(quiz.id, true, userId);
      return apiSuccess(staffQuiz ?? quiz);
    }

    return apiSuccess(quiz);
  } catch (err: any) {
    return apiError(err.message || 'Failed to fetch quiz', 500);
  }
}
