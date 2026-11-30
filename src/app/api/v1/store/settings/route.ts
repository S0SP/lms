import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { storeService } from '@/services/storeService';
import { storeSettingsSchema } from '@/validators/storeValidator';
import { db } from '@/lib/drizzle';
import { users } from '@/db/schema';
import { eq } from 'drizzle-orm';

// GET /api/v1/store/settings — public (no auth for store page)
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const orgId = searchParams.get('orgId');

  if (!orgId) return apiError('orgId is required', 400);

  const settings = await storeService.getSettings(orgId);

  return apiSuccess(settings);
}

// PATCH /api/v1/store/settings — admin only
export async function PATCH(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin']);
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  try {
    const body = await req.json();
    const parsed = storeSettingsSchema.safeParse(body);
    if (!parsed.success) return apiError(parsed.error.message, 400);

    const [dbUser] = await db
      .select({ orgId: users.orgId, role: users.role })
      .from(users)
      .where(eq(users.id, session.user.id))
      .limit(1);

    if (!dbUser) {
      return apiError('Unauthorized', 401);
    }

    if (dbUser.orgId && dbUser.orgId !== parsed.data.orgId) {
      return apiError('Forbidden: cannot modify settings for another organization', 403);
    }

    if (!dbUser.orgId && dbUser.role !== 'owner') {
      return apiError('Forbidden: user is not associated with an organization', 403);
    }

    const updated = await storeService.updateSettings(parsed.data);

    return apiSuccess(updated);
  } catch (err: any) {
    console.error('[store/settings] PATCH error:', err);
    return apiError(err?.message || 'Failed to update store settings', 500);
  }
}
