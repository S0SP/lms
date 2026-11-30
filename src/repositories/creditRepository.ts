import { db } from '@/lib/drizzle';
import { credits, creditLedger, users, courseEnrollments } from '@/db/schema';
import { eq, and, sql, desc } from 'drizzle-orm';
import { z } from 'zod';
import { adjustCreditSchema } from '@/validators/creditValidator';

export const creditRepository = {
  async getCredit(courseId: string, learnerId: string) {
    const [credit] = await db
      .select()
      .from(credits)
      .where(and(eq(credits.courseId, courseId), eq(credits.learnerId, learnerId)))
      .limit(1);

    return credit;
  },

  async getCreditHistory(courseId: string, learnerId: string, limit = 50) {
    return await db
      .select({
        id: creditLedger.id,
        delta: creditLedger.delta,
        balanceAfter: creditLedger.balanceAfter,
        note: creditLedger.note,
        source: creditLedger.source,
        sessionId: creditLedger.sessionId,
        createdAt: creditLedger.createdAt,
        adjustedByName: users.name,
      })
      .from(creditLedger)
      .leftJoin(users, eq(creditLedger.adjustedBy, users.id))
      .where(and(eq(creditLedger.courseId, courseId), eq(creditLedger.learnerId, learnerId)))
      .orderBy(desc(creditLedger.createdAt))
      .limit(limit);
  },

  async adjustCredit(data: z.infer<typeof adjustCreditSchema>, adminId: string) {
    return await db.transaction(async (tx) => {
      // 0. Ensure learner is enrolled in the course
      await tx
        .insert(courseEnrollments)
        .values({
          courseId: data.courseId,
          learnerId: data.learnerId,
          status: 'active',
        })
        .onConflictDoNothing();

      // 1. Upsert the credits balance atomically
      const [updated] = await tx
        .insert(credits)
        .values({
          courseId: data.courseId,
          learnerId: data.learnerId,
          total: String(Math.max(0, data.delta)),
          consumed: '0',
          adjustedBy: adminId,
          adjustedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [credits.courseId, credits.learnerId],
          set: {
            total: sql`credits.total + ${data.delta}`,
            adjustedBy: adminId,
            adjustedAt: new Date(),
            updatedAt: new Date(),
          },
        })
        .returning();

      // 2. Compute remaining balance consistently (total - consumed)
      const balanceAfter = Number(updated?.total ?? 0) - Number(updated?.consumed ?? 0);

      // 3. Append a ledger entry
      await tx.insert(creditLedger).values({
        courseId: data.courseId,
        learnerId: data.learnerId,
        delta: String(data.delta),
        balanceAfter: balanceAfter.toFixed(2),
        note: (data as any).note ?? data.reason ?? null,
        source: 'admin',
        adjustedBy: adminId,
      });

      return updated;
    });
  },

  /**
   * Session-triggered deduction: called when a session is marked complete.
   * Silently skips if learner has no credit record.
   */
  async consumeSessionCredit(
    courseId: string,
    learnerId: string,
    sessionId: string,
    creditsToConsume = 1.0
  ) {
    return await db.transaction(async (tx) => {
      const [updatedCredit] = await tx
        .update(credits)
        .set({
          consumed: sql`credits.consumed + ${creditsToConsume}`,
          updatedAt: new Date(),
        })
        .where(and(eq(credits.courseId, courseId), eq(credits.learnerId, learnerId)))
        .returning();

      if (!updatedCredit) return null;

      const balanceAfter = Number(updatedCredit.total) - Number(updatedCredit.consumed);

      await tx.insert(creditLedger).values({
        courseId,
        learnerId,
        delta: String(-creditsToConsume),
        balanceAfter: balanceAfter.toFixed(2),
        note: 'Session completed',
        source: 'session',
        sessionId,
      });

      return updatedCredit;
    });
  },
};
