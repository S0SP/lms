import { type NextRequest } from 'next/server';
import crypto from 'crypto';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { db } from '@/lib/drizzle';
import {
  users,
  courses,
  courseEnrollments,
  paymentTransactions,
  credits as creditsTable,
  creditLedger,
} from '@/db/schema';
import { eq, and, sql } from 'drizzle-orm';
import { enrollStudentInClass } from '@/services/enrollmentService';

const manualPaymentSchema = z.object({
  learnerId: z.string().uuid(),
  courseId: z.string().uuid().optional(),
  amount: z.number().positive(),
  currency: z.string().trim().min(1).default('INR'),
  paymentMethod: z.enum(['upi', 'bank_transfer', 'cash', 'other']),
  referenceNumber: z.string().trim().min(1).optional(),
  credits: z.number().nonnegative().optional(),
  note: z.string().trim().optional(),
  enrollIfNeeded: z.boolean().default(true),
});

export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin']);
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return apiError('Invalid JSON body', 400);
    }

    const parsed = manualPaymentSchema.safeParse(body);
    if (!parsed.success) {
      return apiError(parsed.error.message, 400);
    }

    const {
      learnerId,
      courseId,
      amount,
      currency,
      paymentMethod,
      referenceNumber,
      credits,
      note,
      enrollIfNeeded,
    } = parsed.data;

    if (credits && credits > 0 && !courseId) {
      return apiError('courseId is required when adding credits', 400);
    }

    const [learner] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, learnerId))
      .limit(1);

    if (!learner) {
      return apiError('Learner not found', 404);
    }

    if (courseId) {
      const [course] = await db
        .select({ id: courses.id })
        .from(courses)
        .where(eq(courses.id, courseId))
        .limit(1);

      if (!course) {
        return apiError('Course not found', 404);
      }
    }

    const adminId = session.user.id as string;
    const providerRefId = referenceNumber
      ? `${paymentMethod}:${referenceNumber}`
      : `${paymentMethod}:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`;

    const result = await db.transaction(async (tx) => {
      let enrollmentId: string | null = null;

      if (courseId) {
        const [existingEnrollment] = await tx
          .select({ id: courseEnrollments.id, status: courseEnrollments.status })
          .from(courseEnrollments)
          .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.learnerId, learnerId)))
          .limit(1);

        if (existingEnrollment) {
          enrollmentId = existingEnrollment.id;
          if (enrollIfNeeded && existingEnrollment.status !== 'active') {
            await tx
              .update(courseEnrollments)
              .set({ status: 'active', completedAt: null })
              .where(eq(courseEnrollments.id, existingEnrollment.id));
          }
        } else if (enrollIfNeeded) {
          const [createdEnrollment] = await tx
            .insert(courseEnrollments)
            .values({
              courseId,
              learnerId,
              status: 'active',
            })
            .returning({ id: courseEnrollments.id });
          enrollmentId = createdEnrollment.id;
        }
      }

      // Note: payment_provider enum in schema is ['razorpay', 'stripe', 'manual'];
      // specific method ('upi', 'bank_transfer', etc.) is recorded in rawPayloadJson & providerRefId.
      const [transaction] = await tx
        .insert(paymentTransactions)
        .values({
          enrollmentId,
          provider: 'manual',
          providerRefId,
          amount: amount.toFixed(2),
          currency: currency.toUpperCase(),
          status: 'paid',
          rawPayloadJson: {
            providerTag: `manual_${paymentMethod}`,
            paymentMethod,
            referenceNumber: referenceNumber ?? null,
            recordedBy: adminId,
            learnerId,
            courseId: courseId ?? null,
            credits: credits ?? 0,
            note: note ?? null,
            enrollIfNeeded,
          },
        })
        .returning();

      let updatedCredit = null;
      if (credits && credits > 0 && courseId) {
        const [cred] = await tx
          .insert(creditsTable)
          .values({
            courseId,
            learnerId,
            total: credits.toFixed(2),
            consumed: '0.00',
            adjustedBy: adminId,
            adjustedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [creditsTable.courseId, creditsTable.learnerId],
            set: {
              total: sql`credits.total + ${credits}`,
              adjustedBy: adminId,
              adjustedAt: new Date(),
              updatedAt: new Date(),
            },
          })
          .returning();

        updatedCredit = cred;
        const balanceAfter = Number(cred.total) - Number(cred.consumed);

        await tx.insert(creditLedger).values({
          courseId,
          learnerId,
          delta: credits.toFixed(2),
          balanceAfter: balanceAfter.toFixed(2),
          note:
            note ||
            `Manual ${paymentMethod} payment${referenceNumber ? ` (${referenceNumber})` : ''}`,
          source: 'admin',
          adjustedBy: adminId,
        });
      }

      return { transaction, enrollmentId, credit: updatedCredit };
    });

    if (courseId && enrollIfNeeded) {
      try {
        await enrollStudentInClass(learnerId, courseId);
      } catch (enrollErr: any) {
        console.warn('[Manual Payment] Session sync note:', enrollErr?.message);
      }
    }

    return apiSuccess(result, undefined, 201);
  } catch (err: any) {
    if (err?.code === '23505') {
      return apiError('A manual payment with this reference number already exists', 409);
    }
    console.error('[Payments] Manual payment error:', err);
    return apiError(err.message || 'Failed to record manual payment', 500);
  }
}
