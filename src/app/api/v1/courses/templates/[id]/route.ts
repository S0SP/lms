import { type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError, parseBody } from '@/lib/api';
import { courseService } from '@/services/courseService';

const patchTemplateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().nullable().optional(),
  board: z.string().max(100).nullable().optional(),
  grade: z.string().max(100).nullable().optional(),
  thumbnailUrl: z.string().url().nullable().optional().or(z.literal('')),
  defaultSessionDurationMin: z.number().int().positive().max(480).optional(),
  sellingPageJson: z.unknown().optional(),
  sections: z.array(z.any()).optional(),
});

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator']);
  if (error) return error;

  const { id } = await params;
  const template = await courseService.getCourseById(id);
  if (!template || !template.isTemplate) {
    return apiError('Template not found', 404);
  }

  return apiSuccess(template);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth(['owner', 'admin']);
  if (error) return error;

  const { id } = await params;
  const existing = await courseService.getCourseById(id);
  if (!existing || !existing.isTemplate) {
    return apiError('Template not found', 404);
  }

  const { data: parsedBody, error: bodyError } = await parseBody(req, patchTemplateSchema);
  if (bodyError || !parsedBody) return bodyError!;

  try {
    const { sections, ...courseFields } = parsedBody;
    const updated = await courseService.updateCourse(id, courseFields as any);

    if (sections) {
      await courseService.updateCurriculum(id, sections);
    }

    return apiSuccess(updated);
  } catch (err: any) {
    return apiError(err.message || 'Failed to update template', 500);
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth(['owner', 'admin']);
  if (error) return error;

  const { id } = await params;
  const deleted = await courseService.deleteTemplate(id);
  if (!deleted) {
    return apiError('Template not found', 404);
  }

  return apiSuccess({ success: true, id });
}
