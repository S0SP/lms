import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { assessmentService } from '@/services/assessmentService';
import { resolveCourseIdFromResource, canAccessCourse } from '@/lib/authz';

// POST /api/v1/assignments/[id]/submit
// Student uploads completed assignment files
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const { id } = await params;
  if (!id) return apiError('Assignment ID is required', 400);

  const learnerId = (session.user as any)?.id as string;
  const userRole = ((session.user as any)?.role as string) || '';
  if (!learnerId) return apiError('Unauthorized', 401);

  try {
    // Resolve assessment by ID or resourceId
    let assignment = await assessmentService.getAssessment(id);
    if (!assignment) {
      assignment = await assessmentService.getAssessmentByResourceId(id);
    }
    if (!assignment) return apiError('Assignment not found', 404);

    const courseId = await resolveCourseIdFromResource(assignment.resourceId);
    if (!courseId) return apiError('Assignment not found', 404);

    const hasAccess = await canAccessCourse(learnerId, userRole, courseId);
    if (!hasAccess) return apiError('Forbidden', 403);

    const body = await req.json();
    const { fileR2Keys } = body;

    if (!fileR2Keys || !Array.isArray(fileR2Keys) || fileR2Keys.length === 0) {
      return apiError('At least one uploaded file key (fileR2Keys) is required', 400);
    }

    const submission = await assessmentService.submitAssignment({
      assessmentId: assignment.id,
      learnerId,
      fileR2Keys,
    });

    return apiSuccess(submission, undefined, 201);
  } catch (err: any) {
    return apiError(err.message || 'Failed to submit assignment', 400);
  }
}
