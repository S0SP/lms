import { NextRequest } from 'next/server';
import { z } from 'zod';
import crypto from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { db } from '@/lib/drizzle';
import { users } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { apiError, apiSuccess } from '@/lib/api';
import { sendPinReminderEmail } from '@/lib/email';
import { config } from '@/config/unifiedConfig';
import { authLimiter } from '@/middleware/rateLimiter';

const resendPinSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
});

const GENERIC_SUCCESS_MESSAGE =
  'If an eligible account exists for this email, a 4-digit PIN has been sent. Please check your inbox.';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const parsed = resendPinSchema.safeParse(body);

    if (!parsed.success) {
      return apiError(parsed.error.issues[0]?.message || 'Valid email required', 400);
    }

    const lowerEmail = parsed.data.email.toLowerCase().trim();
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
    const rl = await authLimiter.limit(`resend-pin:${ip}:${lowerEmail}`);
    if (!rl.success) {
      return apiError('Too many PIN requests. Please try again later.', 429);
    }

    // Look up user in database
    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        loginPin: users.loginPin,
        isActive: users.isActive,
      })
      .from(users)
      .where(eq(users.email, lowerEmail))
      .limit(1);

    // Prevent account, status, or role enumeration by returning generic 200
    if (!user || !user.isActive || user.role !== 'learner') {
      return apiSuccess({
        success: true,
        message: GENERIC_SUCCESS_MESSAGE,
      });
    }

    // Generate a fresh 4-digit PIN if unset or already hashed (cannot recover hashed PIN)
    let rawPin = user.loginPin;
    if (!rawPin || rawPin.startsWith('$argon2')) {
      rawPin = crypto.randomInt(1000, 10000).toString();
      const hashedPin = await hash(rawPin);
      await db
        .update(users)
        .set({ loginPin: hashedPin, updatedAt: new Date() })
        .where(eq(users.id, user.id));
    }

    // Send email with login PIN
    await sendPinReminderEmail({
      to: user.email,
      name: user.name,
      pin: rawPin,
      loginUrl: `${config.appUrl}/login`,
    }).catch((err) => console.error('[resend-pin] Failed to send email:', err));

    return apiSuccess({
      success: true,
      message: GENERIC_SUCCESS_MESSAGE,
    });
  } catch (error: any) {
    console.error('[resend-pin] Error:', error);
    return apiError('Failed to process PIN request. Please try again.', 500);
  }
}
