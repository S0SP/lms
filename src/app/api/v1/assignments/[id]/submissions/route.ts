import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { assessmentService } from '@/services/assessmentService';
import { resolveCourseIdFromResource, canManageCourse } from '@/lib/authz';

// GET /api/v1/assignments/[id]/submissions
// Educator views all submissions for this assignment
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator']);
  if (error) return error;

  const { id } = await params;
  if (!id) return apiError('Assignment ID is required', 400);

  const userId = (session.user as any)?.id as string;
  const userRole = ((session.user as any)?.role as string) || '';
  if (!userId) return apiError('Unauthorized', 401);

  try {
    let assignment = await assessmentService.getAssessment(id);
    if (!assignment) {
      assignment = await assessmentService.getAssessmentByResourceId(id);
    }
    if (!assignment) return apiError('Assignment not found', 404);

    const courseId = await resolveCourseIdFromResource(assignment.resourceId);
    if (!courseId) return apiError('Assignment not found', 404);

    const canManage = await canManageCourse(userId, userRole, courseId);
    if (!canManage) return apiError('Forbidden', 403);

    const submissions = await assessmentService.listSubmissions(assignment.id);
    return apiSuccess(submissions);
  } catch (err: any) {
    return apiError(err.message || 'Failed to list submissions', 500);
  }
}
