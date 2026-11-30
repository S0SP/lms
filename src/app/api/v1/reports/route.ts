import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { reportService } from '@/services/reportService';

export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator', 'learner', 'parent']);
  if (error) return error;

  try {
    const role = (session!.user as any).role as string;
    const userId = session!.user!.id as string;
    const { searchParams } = new URL(req.url);

    const rawPage = Number.parseInt(searchParams.get('page') ?? '1', 10);
    const rawPerPage = Number.parseInt(searchParams.get('perPage') ?? '20', 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
    const perPage = Number.isFinite(rawPerPage) && rawPerPage >= 1 ? Math.min(50, rawPerPage) : 20;

    const result = await reportService.getReports({
      role,
      userId,
      learnerId: searchParams.get('learnerId') || undefined,
      courseId: searchParams.get('courseId') || undefined,
      status: searchParams.get('status') || undefined,
      page,
      perPage,
    });

    return apiSuccess(result.reports, { page: result.page, perPage: result.perPage });
  } catch (err: any) {
    console.error('[reports] Failed to list reports:', err);
    return apiError(err.message || 'Failed to list reports', 500);
  }
}
