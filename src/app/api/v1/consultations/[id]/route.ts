import { type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { consultationService } from '@/services/consultationService';
import { updateConsultationSchema } from '@/validators/consultationValidator';

const uuidSchema = z.string().uuid();

// GET /api/v1/consultations/[id]
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth(['owner', 'admin']);
  if (error) return error;

  const { id } = await params;
  if (!id || !uuidSchema.safeParse(id).success) {
    return apiError('Valid consultation ID is required', 400);
  }

  const consultation = await consultationService.getConsultationById(id);
  if (!consultation) return apiError('Consultation not found', 404);

  return apiSuccess(consultation);
}

// PATCH /api/v1/consultations/[id]
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth(['owner', 'admin']);
  if (error) return error;

  const { id } = await params;
  if (!id || !uuidSchema.safeParse(id).success) {
    return apiError('Valid consultation ID is required', 400);
  }

  try {
    const body = await req.json();
    const parsed = updateConsultationSchema.safeParse(body);
    if (!parsed.success) return apiError(parsed.error.message, 400);

    const updated = await consultationService.updateConsultation(id, parsed.data);
    if (!updated) return apiError('Consultation not found', 404);

    return apiSuccess(updated);
  } catch (err: any) {
    console.error('[consultations/[id]] PATCH error:', err);
    return apiError(err?.message || 'Failed to update consultation', 500);
  }
}
