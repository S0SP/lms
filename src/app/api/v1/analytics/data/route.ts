import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { db } from '@/lib/drizzle';
import { courses, users, sessions, sessionAttendees, courseEnrollments } from '@/db/schema';
import { eq, and, desc, gte, lte, sql, inArray } from 'drizzle-orm';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin']);
  if (error) return error;

  try {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    // 1. Core platform counts
    const [totalCoursesRes] = await db.select({ count: sql<number>`count(*)::int` }).from(courses);
    const [totalLearnersRes] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.role, 'learner'));
    const [totalEducatorsRes] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.role, 'educator'));

    // 2. Today's session statistics
    const todaySessions = await db
      .select({
        id: sessions.id,
        status: sessions.status,
        scheduledAt: sessions.scheduledAt,
        durationMin: sessions.durationMin,
      })
      .from(sessions)
      .where(and(gte(sessions.scheduledAt, startOfToday), lte(sessions.scheduledAt, endOfToday)));

    let scheduledToday = 0;
    let liveToday = 0;
    let runningLateToday = 0;
    let completedToday = 0;

    for (const s of todaySessions) {
      if (s.status === 'live') {
        liveToday++;
      } else if (s.status === 'completed') {
        completedToday++;
      } else if (s.status === 'scheduled') {
        const sessionTime = new Date(s.scheduledAt).getTime();
        if (sessionTime < now.getTime() - 10 * 60 * 1000) {
          runningLateToday++;
        } else {
          scheduledToday++;
        }
      }
    }

    // 3. Growth data series (weekly intervals via grouped SQL)
    const weeksCount = 12;
    const earliestWeekStart = new Date(now.getTime() - ((weeksCount - 1) * 7 + 6) * 24 * 60 * 60 * 1000);
    const nowIso = now.toISOString();

    const [learnersWeeklyRows, sessionsWeeklyRows] = await Promise.all([
      db
        .select({
          weekIdx: sql<number>`floor(extract(epoch from (${nowIso}::timestamptz - ${users.createdAt})) / (7 * 86400))::int`,
          count: sql<number>`count(*)::int`,
        })
        .from(users)
        .where(and(eq(users.role, 'learner'), gte(users.createdAt, earliestWeekStart), lte(users.createdAt, now)))
        .groupBy(sql`1`),
      db
        .select({
          weekIdx: sql<number>`floor(extract(epoch from (${nowIso}::timestamptz - ${sessions.scheduledAt})) / (7 * 86400))::int`,
          count: sql<number>`count(*)::int`,
        })
        .from(sessions)
        .where(and(gte(sessions.scheduledAt, earliestWeekStart), lte(sessions.scheduledAt, now)))
        .groupBy(sql`1`),
    ]);

    const learnersByWeek = new Map(learnersWeeklyRows.map((r) => [r.weekIdx, r.count]));
    const sessionsByWeek = new Map(sessionsWeeklyRows.map((r) => [r.weekIdx, r.count]));

    const learnersGrowth: { date: string; count: number }[] = [];
    const sessionsGrowth: { date: string; count: number }[] = [];

    for (let i = weeksCount - 1; i >= 0; i--) {
      const weekEnd = new Date(now.getTime() - i * 7 * 24 * 60 * 60 * 1000);
      const label = weekEnd.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
      learnersGrowth.push({ date: label, count: learnersByWeek.get(i) ?? 0 });
      sessionsGrowth.push({ date: label, count: sessionsByWeek.get(i) ?? 0 });
    }

    // 4. Fetch all sessions with course and educator names
    const allSessions = await db
      .select({
        id: sessions.id,
        title: sessions.title,
        courseId: sessions.courseId,
        courseName: courses.name,
        courseCode: courses.shortCode,
        courseType: courses.type,
        educatorId: sessions.educatorId,
        educatorName: users.name,
        scheduledAt: sessions.scheduledAt,
        durationMin: sessions.durationMin,
        status: sessions.status,
        recordingUrl: sessions.recordingUrl,
        meetingUrl: sessions.zoomMeetingUrl,
        aiSummary: sessions.aiSummary,
        creditsConsumed: sessions.creditsConsumed,
        createdAt: sessions.createdAt,
      })
      .from(sessions)
      .leftJoin(courses, eq(sessions.courseId, courses.id))
      .leftJoin(users, eq(sessions.educatorId, users.id))
      .orderBy(desc(sessions.scheduledAt))
      .limit(300);

    // 5. Fetch course analytics (grouped SQL aggregations)
    const allCourses = await db
      .select({
        id: courses.id,
        name: courses.name,
        shortCode: courses.shortCode,
        type: courses.type,
        status: courses.status,
        board: courses.board,
        grade: courses.grade,
      })
      .from(courses)
      .limit(100);

    const courseIds = allCourses.map((c) => c.id);
    const [courseEnrollmentRows, courseSessionRows] = courseIds.length
      ? await Promise.all([
          db
            .select({
              courseId: courseEnrollments.courseId,
              count: sql<number>`count(*)::int`,
            })
            .from(courseEnrollments)
            .where(inArray(courseEnrollments.courseId, courseIds))
            .groupBy(courseEnrollments.courseId),
          db
            .select({
              courseId: sessions.courseId,
              count: sql<number>`count(*)::int`,
              totalDuration: sql<number>`coalesce(sum(${sessions.durationMin}), 0)::int`,
            })
            .from(sessions)
            .where(inArray(sessions.courseId, courseIds))
            .groupBy(sessions.courseId),
        ])
      : [[], []];

    const courseEnrollmentMap = new Map(courseEnrollmentRows.map((r) => [r.courseId, r.count]));
    const courseSessionMap = new Map(courseSessionRows.map((r) => [r.courseId, r]));

    const courseStatsList = allCourses.map((c) => {
      const sessStats = courseSessionMap.get(c.id);
      return {
        id: c.id,
        name: c.name,
        shortCode: c.shortCode,
        type: c.type,
        board: c.board,
        grade: c.grade,
        status: c.status,
        learnersCount: courseEnrollmentMap.get(c.id) ?? 0,
        sessionsCount: sessStats?.count ?? 0,
        durationMin: sessStats?.totalDuration ?? 0,
        chitChats: 0,
        tests: 0,
        polls: 0,
        assessments: 0,
        resources: 0,
      };
    });

    // 6. Fetch educator analytics (grouped SQL aggregations)
    const allEducators = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        avatar: users.avatarUrl,
      })
      .from(users)
      .where(eq(users.role, 'educator'))
      .limit(100);

    const educatorIds = allEducators.map((e) => e.id);
    const educatorSessionRows = educatorIds.length
      ? await db
          .select({
            educatorId: sessions.educatorId,
            coursesCount: sql<number>`count(distinct ${sessions.courseId})::int`,
            sessionsCount: sql<number>`count(*)::int`,
            totalDuration: sql<number>`coalesce(sum(${sessions.durationMin}), 0)::int`,
          })
          .from(sessions)
          .where(inArray(sessions.educatorId, educatorIds))
          .groupBy(sessions.educatorId)
      : [];

    const educatorSessionMap = new Map(educatorSessionRows.map((r) => [r.educatorId, r]));

    const educatorStatsList = allEducators.map((edu) => {
      const stats = educatorSessionMap.get(edu.id);
      return {
        id: edu.id,
        name: edu.name || 'Educator',
        email: edu.email,
        avatar: edu.avatar,
        coursesCount: stats?.coursesCount ?? 0,
        sessionsCount: stats?.sessionsCount ?? 0,
        durationMin: stats?.totalDuration ?? 0,
        chitChats: 0,
        tests: 0,
        polls: 0,
        assessments: 0,
        resources: 0,
      };
    });

    // 7. Fetch learner analytics (grouped SQL aggregations)
    const allLearners = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        avatar: users.avatarUrl,
      })
      .from(users)
      .where(eq(users.role, 'learner'))
      .limit(100);

    const learnerIds = allLearners.map((l) => l.id);
    const [learnerEnrollmentRows, learnerSessionRows] = learnerIds.length
      ? await Promise.all([
          db
            .select({
              learnerId: courseEnrollments.learnerId,
              count: sql<number>`count(*)::int`,
            })
            .from(courseEnrollments)
            .where(inArray(courseEnrollments.learnerId, learnerIds))
            .groupBy(courseEnrollments.learnerId),
          db
            .select({
              learnerId: sessionAttendees.learnerId,
              count: sql<number>`count(*)::int`,
              totalDuration: sql<number>`coalesce(sum(${sessions.durationMin}), 0)::int`,
            })
            .from(sessionAttendees)
            .innerJoin(sessions, eq(sessionAttendees.sessionId, sessions.id))
            .where(inArray(sessionAttendees.learnerId, learnerIds))
            .groupBy(sessionAttendees.learnerId),
        ])
      : [[], []];

    const learnerEnrollmentMap = new Map(learnerEnrollmentRows.map((r) => [r.learnerId, r.count]));
    const learnerSessionMap = new Map(learnerSessionRows.map((r) => [r.learnerId, r]));

    const learnerStatsList = allLearners.map((lrn) => {
      const sessStats = learnerSessionMap.get(lrn.id);
      return {
        id: lrn.id,
        name: lrn.name || 'Learner',
        email: lrn.email,
        avatar: lrn.avatar,
        coursesCount: learnerEnrollmentMap.get(lrn.id) ?? 0,
        sessionsCount: sessStats?.count ?? 0,
        durationMin: sessStats?.totalDuration ?? 0,
        chitChats: 0,
        tests: 0,
        polls: 0,
        assessments: 0,
      };
    });

    // 8. Generate Activity Logs from real DB records
    const recentSessionsForLogs = await db
      .select({
        id: sessions.id,
        title: sessions.title,
        status: sessions.status,
        scheduledAt: sessions.scheduledAt,
        courseName: courses.name,
        courseCode: courses.shortCode,
        educatorName: users.name,
        educatorRole: users.role,
        createdAt: sessions.createdAt,
      })
      .from(sessions)
      .leftJoin(courses, eq(sessions.courseId, courses.id))
      .leftJoin(users, eq(sessions.educatorId, users.id))
      .orderBy(desc(sessions.createdAt))
      .limit(25);

    const activityLogs = recentSessionsForLogs.map((s, idx) => ({
      id: `log-sess-${s.id}-${idx}`,
      userName: s.educatorName || 'Educator',
      userRole: s.educatorRole ? s.educatorRole.charAt(0).toUpperCase() + s.educatorRole.slice(1) : 'Educator',
      eventType: 'Session',
      action: s.status === 'cancelled' ? 'Session cancelled' : 'Session created',
      details: `Course: ${s.courseName || s.title || 'Personalized'}, ${s.courseCode || '1:1'} ${new Date(s.scheduledAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}, ${new Date(s.scheduledAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })}`,
      createdAt: (s.createdAt || new Date()).toISOString(),
    }));

    return apiSuccess({
      overview: {
        totalCourses: totalCoursesRes?.count ?? 0,
        totalLearners: totalLearnersRes?.count ?? 0,
        totalEducators: totalEducatorsRes?.count ?? 0,
        todayStats: {
          scheduled: scheduledToday,
          live: liveToday,
          runningLate: runningLateToday,
          completed: completedToday,
        },
        chartData: {
          learners: learnersGrowth,
          sessions: sessionsGrowth,
        },
      },
      sessions: allSessions,
      courses: courseStatsList,
      educators: educatorStatsList,
      learners: learnerStatsList,
      logs: activityLogs,
    });
  } catch (err: any) {
    console.error('Analytics data fetch error:', err);
    return apiError(err.message || 'Failed to fetch analytics data', 500);
  }
}
