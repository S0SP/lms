import { type NextRequest } from 'next/server';
import crypto from 'crypto';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { db } from '@/lib/drizzle';
import {
  paymentTransactions,
  courseEnrollments,
  credits as creditsTable,
  creditLedger,
} from '@/db/schema';
import { eq, and, sql } from 'drizzle-orm';
import { config } from '@/config/unifiedConfig';
import { enrollStudentInClass } from '@/services/enrollmentService';

const verifyPaymentSchema = z.object({
  orderId: z.string().min(1),
  paymentId: z.string().optional(),
  signature: z.string().optional(),
});

function verifyRazorpaySignature(orderId: string, paymentId: string, signature: string, secret: string): boolean {
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedSig, 'hex');
  const providedBuf = Buffer.from(signature, 'hex');
  return expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  try {
    const body = await req.json();
    const parsed = verifyPaymentSchema.safeParse(body);
    if (!parsed.success) {
      return apiError(parsed.error.message, 400);
    }

    const { orderId, paymentId, signature } = parsed.data;
    const isLiveMode = config.razorpay.enabled || config.isProd;

    if (isLiveMode) {
      if (!config.razorpay.keySecret) {
        return apiError('Payment gateway is not configured', 503);
      }
      if (!paymentId || !signature) {
        return apiError('paymentId and signature are required', 400);
      }
      if (orderId.startsWith('order_sim_') || paymentId.startsWith('pay_sim_')) {
        return apiError('Simulated payments are not permitted', 400);
      }
      if (!verifyRazorpaySignature(orderId, paymentId, signature, config.razorpay.keySecret)) {
        return apiError('Invalid payment signature', 400);
      }
    }

    const finalPaymentId = paymentId || `pay_sim_${Date.now()}`;

    const [existingTx] = await db
      .select()
      .from(paymentTransactions)
      .where(and(eq(paymentTransactions.provider, 'razorpay'), eq(paymentTransactions.providerRefId, orderId)))
      .limit(1);

    if (!existingTx) {
      return apiError('Payment order not found', 404);
    }

    const payload = (existingTx.rawPayloadJson as Record<string, any>) ?? {};
    const userRole = (session.user as any).role as string;
    const isAdmin = userRole === 'owner' || userRole === 'admin';
    if (!isAdmin && payload.userId !== session.user.id) {
      return apiError('Forbidden', 403);
    }

    const targetLearnerId = (payload.learnerId as string | undefined) || (payload.userId as string | undefined) || session.user.id;
    const targetCourseId = (payload.courseId as string | undefined) || undefined;
    const targetCredits = typeof payload.credits === 'number' ? payload.credits : Number(payload.credits || 0);

    const txResult = await db.transaction(async (tx) => {
      const [updatedTx] = await tx
        .update(paymentTransactions)
        .set({
          status: 'paid',
          rawPayloadJson: {
            ...payload,
            razorpayOrderId: orderId,
            razorpayPaymentId: finalPaymentId,
            verifiedBy: session.user!.id,
            verifiedAt: new Date().toISOString(),
          },
          updatedAt: new Date(),
        })
        .where(and(eq(paymentTransactions.id, existingTx.id), eq(paymentTransactions.status, 'created')))
        .returning();

      if (!updatedTx) {
        return { alreadyProcessed: true as const };
      }

      let enrollmentId: string | null = existingTx.enrollmentId ?? null;

      if (targetCourseId && targetLearnerId) {
        const [existingEnrollment] = await tx
          .select({ id: courseEnrollments.id, status: courseEnrollments.status })
          .from(courseEnrollments)
          .where(and(eq(courseEnrollments.courseId, targetCourseId), eq(courseEnrollments.learnerId, targetLearnerId)))
          .limit(1);

        if (!existingEnrollment) {
          const [createdEnrollment] = await tx
            .insert(courseEnrollments)
            .values({
              courseId: targetCourseId,
              learnerId: targetLearnerId,
              status: 'active',
            })
            .returning({ id: courseEnrollments.id });
          enrollmentId = createdEnrollment.id;
        } else {
          enrollmentId = existingEnrollment.id;
          if (existingEnrollment.status !== 'active') {
            await tx
              .update(courseEnrollments)
              .set({ status: 'active', completedAt: null })
              .where(eq(courseEnrollments.id, existingEnrollment.id));
          }
        }

        if (enrollmentId && enrollmentId !== updatedTx.enrollmentId) {
          await tx
            .update(paymentTransactions)
            .set({ enrollmentId })
            .where(eq(paymentTransactions.id, updatedTx.id));
        }
      }

      if (targetCredits > 0 && targetLearnerId && targetCourseId) {
        const [updatedCredit] = await tx
          .insert(creditsTable)
          .values({
            learnerId: targetLearnerId,
            courseId: targetCourseId,
            total: targetCredits.toFixed(2),
            consumed: '0.00',
          })
          .onConflictDoUpdate({
            target: [creditsTable.courseId, creditsTable.learnerId],
            set: {
              total: sql`credits.total + ${targetCredits}`,
              updatedAt: new Date(),
            },
          })
          .returning();

        const balanceAfter = Number(updatedCredit.total) - Number(updatedCredit.consumed);
        await tx.insert(creditLedger).values({
          courseId: targetCourseId,
          learnerId: targetLearnerId,
          delta: targetCredits.toFixed(2),
          balanceAfter: balanceAfter.toFixed(2),
          note: `Online top-up (Payment ${finalPaymentId})`,
          source: 'system',
        });
      }

      return { alreadyProcessed: false as const, enrollmentId };
    });

    if (txResult.alreadyProcessed) {
      return apiSuccess({
        status: existingTx.status,
        orderId,
        paymentId: (payload.razorpayPaymentId as string) || finalPaymentId,
        enrollment: null,
        message: 'Payment already verified',
      });
    }

    let enrollment = null;
    if (targetCourseId && targetLearnerId) {
      try {
        enrollment = await enrollStudentInClass(targetLearnerId, targetCourseId);
      } catch (enrollErr: any) {
        console.warn('[Payments] Course session sync note:', enrollErr?.message);
      }
    }

    return apiSuccess({
      status: 'paid',
      orderId,
      paymentId: finalPaymentId,
      enrollment,
      message: 'Payment verified and processed successfully',
    });
  } catch (err: any) {
    console.error('[Payments] Verify error:', err);
    return apiError(err.message || 'Payment verification failed', 500);
  }
}
