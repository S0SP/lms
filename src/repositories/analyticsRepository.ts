import { db } from '@/lib/drizzle';
import { courses, users, monthlyReports, sessions } from '@/db/schema';
import { and, eq, count, sql } from 'drizzle-orm';

export const analyticsRepository = {
  async getOverviewStats() {
    const [
      [totalLearnersRow],
      [totalEducatorsRow],
      [activeCoursesRow],
      [sessionsThisMonthRow],
      [pendingReportsRow],
    ] = await Promise.all([
      db.select({ count: count() }).from(users).where(eq(users.role, 'learner')),
      db.select({ count: count() }).from(users).where(eq(users.role, 'educator')),
      db.select({ count: count() }).from(courses).where(eq(courses.status, 'published')),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(sessions)
        .where(
          and(
            sql`${sessions.scheduledAt} >= date_trunc('month', now())`,
            sql`${sessions.scheduledAt} < date_trunc('month', now()) + interval '1 month'`,
          ),
        ),
      db.select({ count: count() }).from(monthlyReports).where(eq(monthlyReports.status, 'draft')),
    ]);

    return {
      totalLearners: totalLearnersRow?.count ?? 0,
      totalEducators: totalEducatorsRow?.count ?? 0,
      activeCourses: activeCoursesRow?.count ?? 0,
      sessionsThisMonth: sessionsThisMonthRow?.count ?? 0,
      pendingReports: pendingReportsRow?.count ?? 0,
    };
  },
};
