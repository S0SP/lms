import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { quizService } from '@/services/quizService';
import { resolveCourseIdFromResource, canAccessCourse } from '@/lib/authz';

async function resolveAuthorizedQuiz(id: string, userId: string, userRole: string) {
  let quiz = await quizService.getQuiz(id, false);
  if (!quiz) {
    quiz = await quizService.getQuizByResourceId(id, false);
  }
  if (!quiz) {
    return { quiz: null, errorResponse: apiError('Quiz not found', 404) };
  }

  const courseId = await resolveCourseIdFromResource(quiz.resourceId);
  if (!courseId) {
    return { quiz: null, errorResponse: apiError('Quiz not found', 404) };
  }

  const hasAccess = await canAccessCourse(userId, userRole, courseId);
  if (!hasAccess) {
    return { quiz: null, errorResponse: apiError('Forbidden', 403) };
  }

  return { quiz, errorResponse: null };
}

// GET /api/v1/quizzes/[id]/attempts
// List learner attempts for this quiz
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const { id } = await params;
  if (!id) return apiError('Quiz ID is required', 400);

  const userId = session.user?.id as string;
  const userRole = ((session.user as any)?.role as string) || '';
  if (!userId) return apiError('Unauthorized', 401);

  try {
    const { quiz, errorResponse } = await resolveAuthorizedQuiz(id, userId, userRole);
    if (errorResponse || !quiz) return errorResponse!;

    const attempts = await quizService.getLearnerAttempts(quiz.id, userId);
    return apiSuccess(attempts);
  } catch (err: any) {
    return apiError(err.message || 'Failed to fetch attempts', 500);
  }
}

// POST /api/v1/quizzes/[id]/attempts
// Starts an attempt or submits answers for auto-grading
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const { id } = await params;
  if (!id) return apiError('Quiz ID is required', 400);

  const userId = session.user?.id as string;
  const userRole = ((session.user as any)?.role as string) || '';
  if (!userId) return apiError('Unauthorized', 401);

  try {
    const { quiz, errorResponse } = await resolveAuthorizedQuiz(id, userId, userRole);
    if (errorResponse || !quiz) return errorResponse!;

    const testId = quiz.id;
    const body = await req.json();
    const action = body.action || (body.answers ? 'submit' : 'start');

    if (action === 'start') {
      const attempt = await quizService.startAttempt(testId, userId);
      return apiSuccess(attempt, undefined, 201);
    }

    if (action === 'submit') {
      const { attemptId, answers } = body;
      if (!attemptId) return apiError('attemptId is required for submission', 400);
      if (!answers || !Array.isArray(answers)) return apiError('answers array is required', 400);

      const result = await quizService.submitAttempt({
        attemptId,
        learnerId: userId,
        answers,
      });

      return apiSuccess(result);
    }

    if (action === 'draft' || action === 'heartbeat') {
      const { attemptId, answers } = body;
      if (!attemptId) return apiError('attemptId is required for draft auto-save', 400);
      if (!answers || !Array.isArray(answers)) return apiError('answers array is required', 400);

      const saved = await quizService.saveDraftAttempt(attemptId, userId, answers);
      return apiSuccess(saved);
    }

    return apiError('Invalid action. Expected "start", "submit", or "draft"', 400);
  } catch (err: any) {
    return apiError(err.message || 'Failed to process quiz attempt', 400);
  }
}
