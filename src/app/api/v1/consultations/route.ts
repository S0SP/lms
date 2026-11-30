import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { consultationService } from '@/services/consultationService';
import { createConsultationSchema } from '@/validators/consultationValidator';
import { apiLimiter } from '@/middleware/rateLimiter';

export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin']);
  if (error) return error;

  const { searchParams } = new URL(req.url);

  const result = await consultationService.getConsultations({
    q: searchParams.get('q') ?? '',
    status: searchParams.get('status') || undefined,
    page: Math.max(1, parseInt(searchParams.get('page') ?? '1')),
    perPage: Math.min(100, parseInt(searchParams.get('perPage') ?? '20'))
  });

  return apiSuccess(result.consultations, {
    total: result.total,
    page: result.page,
    perPage: result.perPage,
  });
}

export async function POST(req: NextRequest) {
  // Public route — rate-limited to prevent spam
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    'anonymous';
  const { success } = await apiLimiter.limit(`consultations:${ip}`);
  if (!success) {
    return apiError('Too many requests. Please try again later.', 429);
  }

  try {
    const body = await req.json();
    const parsed = createConsultationSchema.safeParse(body);
    if (!parsed.success) return apiError(parsed.error.message, 400);

    const consultation = await consultationService.createConsultation(parsed.data);
    return apiSuccess(consultation, undefined, 201);
  } catch (err: any) {
    if (err?.message === 'Organization not found') {
      return apiError('Invalid organization', 404);
    }
    console.error('[consultations] POST error:', err);
    return apiError(err?.message || 'Failed to submit consultation request', 500);
  }
}
