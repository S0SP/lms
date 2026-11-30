import { type NextRequest } from 'next/server';
import crypto from 'crypto';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { db } from '@/lib/drizzle';
import { paymentTransactions, courses, paymentPlans } from '@/db/schema';
import { eq, and, desc } from 'drizzle-orm';
import { config } from '@/config/unifiedConfig';

const createOrderSchema = z.object({
  amount: z.number().positive().optional(),
  currency: z.string().default('INR'),
  courseId: z.string().uuid().optional(),
  paymentPlanId: z.string().uuid().optional(),
  enrollmentId: z.string().uuid().optional(),
  learnerId: z.string().uuid().optional(),
  purpose: z.string().default('course_purchase'),
  credits: z.number().nonnegative().optional(),
});

export async function POST(req: NextRequest) {
  const { session, error } = await requireAuth();
  if (error || !session?.user?.id) return error || apiError('Unauthorized', 401);

  try {
    const body = await req.json();
    const parsed = createOrderSchema.safeParse(body);
    if (!parsed.success) {
      return apiError(parsed.error.message, 400);
    }

    const { amount, currency, courseId, paymentPlanId, enrollmentId, learnerId, purpose, credits } = parsed.data;
    const role = (session.user as any).role as string;
    const targetLearnerId = role === 'learner' ? session.user.id : (learnerId || session.user.id);

    let finalAmount: number;
    let finalCurrency = currency.toUpperCase();
    let finalCredits: number | undefined = credits;
    let resolvedPlanId: string | null = null;

    if (courseId) {
      const [course] = await db
        .select({ id: courses.id, name: courses.name })
        .from(courses)
        .where(eq(courses.id, courseId))
        .limit(1);

      if (!course) {
        return apiError('Course not found', 404);
      }

      const planConditions = paymentPlanId
        ? and(eq(paymentPlans.courseId, courseId), eq(paymentPlans.id, paymentPlanId))
        : eq(paymentPlans.courseId, courseId);

      const [plan] = await db
        .select()
        .from(paymentPlans)
        .where(planConditions)
        .orderBy(desc(paymentPlans.isDefault), desc(paymentPlans.createdAt))
        .limit(1);

      if (!plan) {
        return apiError('No active payment plan found for this course', 400);
      }

      if (plan.type === 'free' || !plan.price || Number(plan.price) <= 0) {
        return apiError('This course does not require a paid order', 400);
      }

      finalAmount = Number(plan.price);
      finalCurrency = (plan.currency || currency).toUpperCase();
      resolvedPlanId = plan.id;

      if (plan.creditPackSize && plan.creditPackSize > 0) {
        finalCredits = plan.creditPackSize;
      } else if (plan.type === 'per_session') {
        finalCredits = 1;
      }
    } else {
      if (!amount || amount <= 0) {
        return apiError('amount is required when courseId is not provided', 400);
      }
      finalAmount = amount;
    }

    if (config.isProd && !config.razorpay.enabled) {
      return apiError('Payment gateway is not configured', 503);
    }

    let razorpayOrderId: string;

    // If real Razorpay keys are configured, create order via Razorpay REST API
    if (config.razorpay.enabled && config.razorpay.keyId && config.razorpay.keySecret) {
      try {
        const authHeader = Buffer.from(
          `${config.razorpay.keyId}:${config.razorpay.keySecret}`
        ).toString('base64');

        const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${authHeader}`,
          },
          body: JSON.stringify({
            amount: Math.round(finalAmount * 100), // convert to paise
            currency: finalCurrency,
            receipt: `rcpt_${Date.now().toString().slice(-8)}`,
            notes: {
              userId: session.user.id,
              learnerId: targetLearnerId,
              courseId: courseId || '',
              purpose,
            },
          }),
        });

        if (!rzpRes.ok) {
          const errText = await rzpRes.text();
          console.error('[Payments] Razorpay order creation failed:', errText);
          return apiError('Failed to create Razorpay payment order', 502);
        }

        const rzpData = await rzpRes.json();
        if (!rzpData?.id) {
          return apiError('Invalid response from Razorpay', 502);
        }
        razorpayOrderId = rzpData.id;
      } catch (rzpErr) {
        console.error('[Payments] Razorpay network error:', rzpErr);
        return apiError('Payment gateway unreachable', 502);
      }
    } else {
      razorpayOrderId = `order_sim_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    }

    // Record pending transaction in database
    const [tx] = await db
      .insert(paymentTransactions)
      .values({
        enrollmentId: enrollmentId || null,
        provider: 'razorpay',
        providerRefId: razorpayOrderId,
        amount: finalAmount.toFixed(2),
        currency: finalCurrency,
        status: 'created',
        rawPayloadJson: {
          userId: session.user.id,
          learnerId: targetLearnerId,
          courseId: courseId ?? null,
          paymentPlanId: resolvedPlanId,
          purpose,
          credits: finalCredits ?? null,
          isSimulated: !config.razorpay.enabled,
        },
      })
      .returning();

    return apiSuccess({
      orderId: razorpayOrderId,
      transactionId: tx.id,
      amount: finalAmount,
      currency: finalCurrency,
      keyId: config.razorpay.keyId || 'rzp_test_simulated_key',
      isSimulated: !config.razorpay.enabled,
    }, undefined, 201);
  } catch (err: any) {
    console.error('[Payments] Create order error:', err);
    return apiError(err.message || 'Failed to initialize payment order', 500);
  }
}
