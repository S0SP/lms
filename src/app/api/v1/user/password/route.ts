import { NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError, parseBody } from '@/lib/api';
import { db } from '@/lib/drizzle';
import { users } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { verify, hash } from '@node-rs/argon2';
import { authLimiter } from '@/middleware/rateLimiter';

const changePasswordSchema = z
  .object({
    currentPassword: z.string().optional(),
    currentPin: z.string().optional(),
    newPassword: z.string().min(6, 'New password must be at least 6 characters long'),
    confirmPassword: z.string().min(1, 'Please confirm your new password'),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'New passwords do not match',
    path: ['confirmPassword'],
  });

// POST /api/v1/user/password
export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  const userId = session.user.id;
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
  const rl = await authLimiter.limit(`password:${ip}:${userId}`);
  if (!rl.success) {
    return apiError('Too many password change attempts. Please try again later.', 429);
  }

  const { data: body, error: parseError } = await parseBody(req, changePasswordSchema);
  if (parseError || !body) return parseError || apiError('Invalid request body', 400);

  const { currentPassword, currentPin, newPassword } = body;

  try {
    // Retrieve active user password hash and loginPin
    const [user] = await db
      .select({ id: users.id, passwordHash: users.passwordHash, loginPin: users.loginPin })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      return apiError('User not found', 404);
    }

    // Verify current password, or current PIN if passwordHash is not set yet
    if (user.passwordHash) {
      if (!currentPassword) {
        return apiError('Current password is required', 400);
      }
      const isValid = await verify(user.passwordHash, currentPassword);
      if (!isValid) {
        return apiError('Current password is incorrect', 400);
      }
    } else if (user.loginPin) {
      const providedPin = (currentPin || currentPassword || '').trim();
      if (!providedPin) {
        return apiError('Current PIN is required', 400);
      }
      const trimmedStoredPin = user.loginPin.trim();
      const pinValid = trimmedStoredPin.startsWith('$argon2')
        ? await verify(trimmedStoredPin, providedPin).catch(() => false)
        : providedPin === trimmedStoredPin;
      if (!pinValid) {
        return apiError('Current PIN is incorrect', 400);
      }
    } else {
      return apiError('Current password or PIN is required', 400);
    }

    // Hash new password using Argon2id
    const newHash = await hash(newPassword);

    await db
      .update(users)
      .set({
        passwordHash: newHash,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));

    return apiSuccess({ message: 'Password updated successfully' });
  } catch (err: any) {
    console.error('Error changing password:', err);
    return apiError('Failed to change password', 500);
  }
}
