import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { assessmentService } from '@/services/assessmentService';
import { resolveCourseIdFromResource, canManageCourse } from '@/lib/authz';

// POST /api/v1/assignments/[id]/submissions/[subId]/grade
// Educator grades a submission
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; subId: string }> }
) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator']);
  if (error) return error;

  const { id, subId } = await params;
  if (!id) return apiError('Assignment ID is required', 400);
  if (!subId) return apiError('Submission ID is required', 400);

  const graderId = (session.user as any)?.id as string;
  const userRole = ((session.user as any)?.role as string) || '';
  if (!graderId) return apiError('Unauthorized', 401);

  try {
    let assignment = await assessmentService.getAssessment(id);
    if (!assignment) {
      assignment = await assessmentService.getAssessmentByResourceId(id);
    }
    if (!assignment) return apiError('Assignment not found', 404);

    const courseId = await resolveCourseIdFromResource(assignment.resourceId);
    if (!courseId) return apiError('Assignment not found', 404);

    const canManage = await canManageCourse(graderId, userRole, courseId);
    if (!canManage) return apiError('Forbidden', 403);

    const body = await req.json();
    const { totalScore, feedback, criteriaScores } = body;

    if (totalScore === undefined || totalScore === null || isNaN(Number(totalScore))) {
      return apiError('Valid totalScore is required', 400);
    }

    const graded = await assessmentService.gradeSubmission({
      submissionId: subId,
      assessmentId: assignment.id,
      gradedBy: graderId,
      totalScore: Number(totalScore),
      feedback: feedback?.trim() || undefined,
      criteriaScores,
    });

    return apiSuccess(graded);
  } catch (err: any) {
    const msg = err.message || 'Failed to grade submission';
    const status = msg.includes('not found')
      ? 404
      : msg.includes('must be') || msg.includes('does not belong') || msg.includes('cannot be negative')
        ? 400
        : 500;
    return apiError(msg, status);
  }
}
