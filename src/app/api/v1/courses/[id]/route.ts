import { type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError, parseBody } from '@/lib/api';
import { canAccessCourse, canManageCourse } from '@/lib/authz';
import { courseService } from '@/services/courseService';

const patchCourseSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  shortCode: z.string().max(20).optional(),
  description: z.string().nullable().optional(),
  type: z.enum(['one_on_one', 'group', 'recorded']).optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
  thumbnailUrl: z.string().url().nullable().optional().or(z.literal('')),
  urlSlug: z.string().max(120).nullable().optional(),
  board: z.string().max(100).nullable().optional(),
  grade: z.string().max(100).nullable().optional(),
  cohortMaxLearners: z.number().int().positive().nullable().optional(),
  defaultSessionDurationMin: z.number().int().positive().max(480).optional(),
  isAdminBooked: z.boolean().optional(),
  sellingPageJson: z.unknown().optional(),
});

// GET /api/v1/courses/[id]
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
    const sanitizedEducators = course.educators.map((e: any) => ({
      id: e.id,
      name: e.name,
      avatarUrl: e.avatarUrl,
    }));

    const sanitizedCurriculum = course.curriculum.map((sec: any) => ({
      ...sec,
      resources: (sec.resources || []).filter(
        (r: any) =>
          r.isPublished === true &&
          (!r.dripReleaseAt || new Date(r.dripReleaseAt) <= now)
      ),
    }));

    const sanitizedLearners =
      role === 'learner'
        ? course.learners.filter((l: any) => l.id === userId)
        : [];

    const sanitizedCredits =
      role === 'learner' && course.credits?.learnerId === userId
        ? course.credits
        : null;

    return apiSuccess({
      ...course,
      educators: sanitizedEducators,
      learners: sanitizedLearners,
      credits: sanitizedCredits,
      curriculum: sanitizedCurriculum,
    });
  }

  return apiSuccess(course);
}

// PATCH /api/v1/courses/[id]
export async function PATCH(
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

  const { data: parsedBody, error: bodyError } = await parseBody(req, patchCourseSchema);
  if (bodyError || !parsedBody) return bodyError!;

  // Validate existence
  const existing = await courseService.getCourseById(id);
  if (!existing) return apiError('Course not found', 404);

  const updated = await courseService.updateCourse(id, parsedBody as any);
  return apiSuccess(updated);
}
