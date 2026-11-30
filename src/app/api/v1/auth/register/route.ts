import { NextRequest } from 'next/server';
import { z } from 'zod';
import { hash } from '@node-rs/argon2';
import crypto from 'node:crypto';
import { db } from '@/lib/drizzle';
import { users, learnerProfiles } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { apiError, apiSuccess } from '@/lib/api';
import { authLimiter } from '@/middleware/rateLimiter';

const registerSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  email: z.string().email('Invalid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  role: z.enum(['learner', 'parent']).default('learner'),
  phone: z.string().nullable().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
    const rl = await authLimiter.limit(`register:${ip}`);
    if (!rl.success) {
      return apiError('Too many registration attempts. Please try again later.', 429);
    }

    const body = await req.json();
    const parsed = registerSchema.safeParse(body);

    if (!parsed.success) {
      const firstError = parsed.error.issues[0]?.message || 'Invalid input data';
      return apiError(firstError, 400);
    }

    const { name, email, password, role, phone } = parsed.data;
    const normalizedEmail = email.toLowerCase().trim();
    const cleanPhone = phone && phone.trim() && phone.trim() !== '+' && !/^\+\d{1,4}$/.test(phone.trim())
      ? phone.trim()
      : null;

    // Check if user already exists
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (existing) {
      return apiError('An account with this email address already exists.', 409);
    }

    // Hash password with Argon2id
    const passwordHash = await hash(password);

    // If 4-digit numeric password or learner role, provide 4-digit loginPin (hashed with Argon2id)
    const rawPin = /^\d{4}$/.test(password)
      ? password
      : (role === 'learner' ? crypto.randomInt(1000, 10000).toString() : null);
    const loginPin = rawPin ? await hash(rawPin) : null;

    // Create user in a transaction and create role profile
    const result = await db.transaction(async (tx) => {
      const [newUser] = await tx
        .insert(users)
        .values({
          name: name.trim(),
          email: normalizedEmail,
          passwordHash,
          role,
          phone: cleanPhone,
          loginPin,
          isActive: true,
        })
        .returning({
          id: users.id,
          name: users.name,
          email: users.email,
          role: users.role,
          createdAt: users.createdAt,
        });

      // Create corresponding role profile extension
      if (role === 'learner') {
        await tx.insert(learnerProfiles).values({
          userId: newUser.id,
          displayName: newUser.name,
        });
      }

      return newUser;
    });

    return apiSuccess(result, undefined, 201);
  } catch (error: any) {
    console.error('Registration API Error:', error);
    return apiError('Failed to register user account.', 500);
  }
}
