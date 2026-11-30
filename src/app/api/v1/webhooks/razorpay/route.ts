import { type NextRequest } from 'next/server';
import crypto from 'crypto';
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

function verifyWebhookSignature(body: string, signature: string, secret: string): boolean {
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(body)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedSignature, 'hex');
  const providedBuf = Buffer.from(signature, 'hex');
  return expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export async function POST(req: NextRequest) {
  try {
    if (!config.razorpay.webhookSecret) {
      return new Response('Webhook secret not configured', { status: 503 });
    }

    const signature = req.headers.get('x-razorpay-signature');
    if (!signature) {
      return new Response('Missing signature', { status: 400 });
    }

    const textBody = await req.text();

    if (!verifyWebhookSignature(textBody, signature, config.razorpay.webhookSecret)) {
      return new Response('Invalid signature', { status: 400 });
    }

    let event: any;
    try {
      event = JSON.parse(textBody);
    } catch {
      return new Response('Invalid JSON payload', { status: 400 });
    }

    if (event.event === 'payment.captured') {
      const paymentEntity = event.payload?.payment?.entity;
      const paymentId = paymentEntity?.id as string | undefined;
      const orderId = paymentEntity?.order_id as string | undefined;

      if (!paymentId || !orderId) {
        return new Response('Missing payment or order id', { status: 400 });
      }

      const txResult = await db.transaction(async (tx) => {
        const [existingTx] = await tx
          .select()
          .from(paymentTransactions)
          .where(and(eq(paymentTransactions.provider, 'razorpay'), eq(paymentTransactions.providerRefId, orderId)))
          .limit(1);

        if (!existingTx) {
          return { processed: false as const, learnerId: undefined, courseId: undefined };
        }

        const payload = (existingTx.rawPayloadJson as Record<string, any>) ?? {};

        const [updatedTx] = await tx
          .update(paymentTransactions)
          .set({
            status: 'paid',
            rawPayloadJson: {
              ...payload,
              razorpayOrderId: orderId,
              razorpayPaymentId: paymentId,
              webhookEvent: event.event,
              webhookReceivedAt: new Date().toISOString(),
            },
            updatedAt: new Date(),
          })
          .where(and(eq(paymentTransactions.id, existingTx.id), eq(paymentTransactions.status, 'created')))
          .returning();

        if (!updatedTx) {
          return { processed: false as const, learnerId: undefined, courseId: undefined };
        }

        const targetLearnerId = (payload.learnerId as string | undefined) || (payload.userId as string | undefined);
        const targetCourseId = payload.courseId as string | undefined;
        const targetCredits = typeof payload.credits === 'number' ? payload.credits : Number(payload.credits || 0);

        if (targetCourseId && targetLearnerId) {
          const [existingEnrollment] = await tx
            .select({ id: courseEnrollments.id, status: courseEnrollments.status })
            .from(courseEnrollments)
            .where(and(eq(courseEnrollments.courseId, targetCourseId), eq(courseEnrollments.learnerId, targetLearnerId)))
            .limit(1);

          let enrollmentId = existingEnrollment?.id ?? null;
          if (!existingEnrollment) {
            const [created] = await tx
              .insert(courseEnrollments)
              .values({
                courseId: targetCourseId,
                learnerId: targetLearnerId,
                status: 'active',
              })
              .returning({ id: courseEnrollments.id });
            enrollmentId = created.id;
          } else if (existingEnrollment.status !== 'active') {
            await tx
              .update(courseEnrollments)
              .set({ status: 'active', completedAt: null })
              .where(eq(courseEnrollments.id, existingEnrollment.id));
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
            note: `Online top-up (Webhook ${paymentId})`,
            source: 'system',
          });
        }

        return {
          processed: true as const,
          learnerId: targetLearnerId,
          courseId: targetCourseId,
        };
      });

      if (txResult.processed && txResult.learnerId && txResult.courseId) {
        try {
          await enrollStudentInClass(txResult.learnerId, txResult.courseId);
        } catch (enrollErr: any) {
          console.warn('[Razorpay Webhook] Session sync note:', enrollErr?.message);
        }
      }
    }

    return new Response('OK', { status: 200 });
  } catch (error: any) {
    console.error('Razorpay Webhook Error:', error);
    return new Response('Internal Server Error', { status: 500 });
  }
}
