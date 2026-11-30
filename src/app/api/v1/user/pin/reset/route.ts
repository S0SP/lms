import { NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { db } from '@/lib/drizzle';
import { users } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { authLimiter } from '@/middleware/rateLimiter';

// POST /api/v1/user/pin/reset
export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  const userId = session.user.id;
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
  const rl = await authLimiter.limit(`pin-reset:${ip}:${userId}`);
  if (!rl.success) {
    return apiError('Too many PIN reset attempts. Please try again later.', 429);
  }

  try {
    // Generate fresh 4-digit PIN and store Argon2id hash
    const newPin = crypto.randomInt(1000, 10000).toString();
    const hashedPin = await hash(newPin);

    await db
      .update(users)
      .set({
        loginPin: hashedPin,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));

    return apiSuccess({
      success: true,
      loginPin: newPin,
      message: 'PIN successfully reset',
    });
  } catch (err: any) {
    console.error('Error resetting login PIN:', err);
    return apiError('Failed to reset login PIN', 500);
  }
}
