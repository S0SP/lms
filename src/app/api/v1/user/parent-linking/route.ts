import { NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError, parseBody } from '@/lib/api';
import { db } from '@/lib/drizzle';
import { parentProfiles, users } from '@/db/schema';
import { eq, and } from 'drizzle-orm';
import { sendParentInvite } from '@/lib/email';
import { authLimiter } from '@/middleware/rateLimiter';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const parentLinkSchema = z.object({
  inviteCode: z.string().trim().min(1).optional(),
  code: z.string().trim().min(1).optional(),
  relationship: z.string().trim().min(1).max(50).optional(),
});

const learnerInviteSchema = z.object({
  email: z.string().trim().email('Valid parent email is required'),
  name: z.string().trim().min(1).max(100).optional(),
  relationship: z.string().trim().min(1).max(50).optional(),
});

// GET /api/v1/user/parent-linking
// Returns the caller's linked parents (if learner) or linked children (if parent).
export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  const role = (session.user as { role?: string }).role;
  const userId = session.user.id;

  try {
    if (role === 'parent') {
      const children = await db
        .select({
          id: parentProfiles.id,
          learnerId: parentProfiles.learnerId,
          learnerName: users.name,
          learnerEmail: users.email,
          relationship: parentProfiles.relationship,
          createdAt: parentProfiles.createdAt,
        })
        .from(parentProfiles)
        .leftJoin(users, eq(parentProfiles.learnerId, users.id))
        .where(eq(parentProfiles.userId, userId));

      return apiSuccess(children);
    }

    if (role !== 'learner') {
      return apiError('Only learner or parent accounts have linked relationships', 400);
    }

    const parents = await db
      .select({
        id: parentProfiles.id,
        name: parentProfiles.name,
        email: parentProfiles.email,
        phone: parentProfiles.phone,
        relationship: parentProfiles.relationship,
        createdAt: parentProfiles.createdAt,
      })
      .from(parentProfiles)
      .where(eq(parentProfiles.learnerId, userId));

    return apiSuccess(parents);
  } catch (err: any) {
    console.error('Error fetching linking profiles:', err);
    return apiError('Failed to fetch profiles', 500);
  }
}

// POST /api/v1/user/parent-linking
export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  const userId = session.user.id;
  const role = (session.user as { role?: string }).role;

  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
  const rl = await authLimiter.limit(`parent-linking:${ip}:${userId}`);
  if (!rl.success) {
    return apiError('Too many linking attempts. Please try again later.', 429);
  }

  try {
    // ─── Case 1: Parent linking a child / learner via high-entropy invite token ──────
    if (role === 'parent') {
      const { data: body, error: parseError } = await parseBody(req, parentLinkSchema);
      if (parseError || !body) return parseError || apiError('Invalid request body', 400);

      const inviteCode = (body.inviteCode || body.code || '').trim();
      if (!inviteCode || !UUID_REGEX.test(inviteCode)) {
        return apiError('A valid high-entropy learner invite code is required.', 400);
      }

      const [invite] = await db
        .select({
          id: parentProfiles.id,
          userId: parentProfiles.userId,
          learnerId: parentProfiles.learnerId,
          relationship: parentProfiles.relationship,
        })
        .from(parentProfiles)
        .where(eq(parentProfiles.id, inviteCode))
        .limit(1);

      if (!invite) {
        return apiError('Invalid or expired invite code. Please check with your learner or administrator.', 404);
      }

      if (invite.userId && invite.userId !== userId) {
        return apiError('This invite code has already been claimed.', 409);
      }

      const [matchedLearner] = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
        })
        .from(users)
        .where(and(eq(users.id, invite.learnerId), eq(users.role, 'learner')))
        .limit(1);

      if (!matchedLearner) {
        return apiError('Associated learner account not found.', 404);
      }

      if (invite.userId === userId) {
        return apiSuccess({ message: 'Learner already linked to your profile', learner: matchedLearner });
      }

      const [updatedLink] = await db
        .update(parentProfiles)
        .set({
          userId,
          ...(body.relationship ? { relationship: body.relationship } : {}),
        })
        .where(eq(parentProfiles.id, invite.id))
        .returning();

      return apiSuccess(
        { message: 'Successfully linked learner', link: updatedLink, learner: matchedLearner },
        undefined,
        201,
      );
    }

    // ─── Case 2: Learner inviting / linking a parent ─────────────────────────────────
    if (role !== 'learner') {
      return apiError('Unauthorized role for linking', 403);
    }

    const { data: body, error: parseError } = await parseBody(req, learnerInviteSchema);
    if (parseError || !body) return parseError || apiError('Invalid request body', 400);

    const normalizedEmail = body.email.toLowerCase().trim();
    const parentName = body.name || normalizedEmail.split('@')[0];

    const [duplicate] = await db
      .select({ id: parentProfiles.id })
      .from(parentProfiles)
      .where(and(eq(parentProfiles.learnerId, userId), eq(parentProfiles.email, normalizedEmail)))
      .limit(1);

    if (duplicate) {
      return apiError('This parent email is already linked or invited.', 409);
    }

    const [newParent] = await db
      .insert(parentProfiles)
      .values({
        learnerId: userId,
        name: parentName,
        email: normalizedEmail,
        relationship: body.relationship || 'parent',
      })
      .returning();

    // Fetch learner's name to personalize invitation email
    const [learner] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    sendParentInvite({
      to: normalizedEmail,
      name: parentName,
      learnerName: learner?.name || session.user.name || 'your scholar',
    }).catch((emailErr) => console.error('[Parent Linking] Email invite error:', emailErr));

    return apiSuccess(newParent, undefined, 201);
  } catch (err: any) {
    console.error('Error linking user:', err);
    return apiError(err.message || 'Failed to complete link request', 500);
  }
}
