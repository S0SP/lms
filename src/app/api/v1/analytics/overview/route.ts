import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { analyticsService } from '@/services/analyticsService';

// GET /api/v1/analytics/overview — admin-only platform KPIs
export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin']);
  if (error) return error;

  try {
    const stats = await analyticsService.getOverviewStats();
    return apiSuccess(stats);
  } catch (err: any) {
    console.error('[analytics/overview] Failed to fetch overview stats:', err);
    return apiError(err.message || 'Failed to fetch overview stats', 500);
  }
}
