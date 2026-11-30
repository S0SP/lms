import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { canAccessCourse, canManageCourse } from '@/lib/authz';
import { courseService } from '@/services/courseService';

// GET /api/v1/courses/[id]/curriculum
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const { id } = await params;
  if (!id) return apiError('Course ID is required', 400);

  const userId = session!.user!.id as string;
  const role = (session!.user as any).role as string;

  const allowed = await canAccessCourse(userId, role, id);
  if (!allowed) return apiError('Forbidden', 403);

  const course = await courseService.getCourseById(id);
  if (!course) return apiError('Course not found', 404);

  if (role === 'learner' || role === 'parent') {
    if (course.status === 'draft' || course.isTemplate) {
      return apiError('Course not found', 404);
    }
    const now = new Date();
    const filtered = course.curriculum.map((sec: any) => ({
      ...sec,
      resources: (sec.resources || []).filter(
        (r: any) =>
          r.isPublished === true &&
          (!r.dripReleaseAt || new Date(r.dripReleaseAt) <= now)
      ),
    }));
    return apiSuccess(filtered);
  }

  return apiSuccess(course.curriculum);
}

// PUT /api/v1/courses/[id]/curriculum
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator']);
  if (error) return error;

  const { id } = await params;
  if (!id) return apiError('Course ID is required', 400);

  const userId = session!.user!.id as string;
  const role = (session!.user as any).role as string;

  const allowed = await canManageCourse(userId, role, id);
  if (!allowed) return apiError('Forbidden', 403);

  const existing = await courseService.getCourseById(id);
  if (!existing) return apiError('Course not found', 404);

  const body = await req.json();
  const sections = body.sections;

  if (!Array.isArray(sections)) {
    return apiError('Expected "sections" array in request body', 400);
  }

  await courseService.updateCurriculum(id, sections);

  const updatedCourse = await courseService.getCourseById(id);
  return apiSuccess(updatedCourse?.curriculum);
}
