import { NextRequest } from 'next/server';
import { db } from '@/lib/drizzle';
import {
  courses,
  users,
  tags,
  educatorTags,
  courseTags,
  sessions,
  courseEducators,
  courseEnrollments,
  parentProfiles,
  sessionAttendees,
} from '@/db/schema';
import { eq, or, desc, and, ne, inArray } from 'drizzle-orm';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { isAdmin } from '@/lib/authz';

const DEFAULT_TIMEZONES = [
  { id: 'Asia/Kolkata', name: 'Asia/Kolkata (GMT +05:30)' },
  { id: 'America/New_York', name: 'America/New_York (GMT -05:00)' },
  { id: 'Europe/London', name: 'Europe/London (GMT +00:00)' },
  { id: 'Asia/Dubai', name: 'Asia/Dubai (GMT +04:00)' },
  { id: 'Asia/Singapore', name: 'Asia/Singapore (GMT +08:00)' },
  { id: 'UTC', name: 'UTC (Coordinated Universal Time)' },
];

export async function GET(req: NextRequest) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator', 'learner', 'parent']);
  if (error) return error;

  const role = (session!.user as any).role as string;
  const userId = session!.user!.id as string;
  const includeEmail = role !== 'learner' && role !== 'parent';

  try {
    let dbCourses: Array<{ id: string; name: string; shortCode: string | null; description: string | null }> = [];
    let dbEducators: Array<{ id: string; name: string; email?: string; avatarUrl: string | null }> = [];
    let dbLearners: Array<{ id: string; name: string; email?: string; avatarUrl: string | null }> = [];

    if (isAdmin(role)) {
      dbCourses = await db
        .select({
          id: courses.id,
          name: courses.name,
          shortCode: courses.shortCode,
          description: courses.description,
        })
        .from(courses)
        .orderBy(courses.name);

      dbEducators = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          avatarUrl: users.avatarUrl,
        })
        .from(users)
        .where(or(eq(users.role, 'educator'), eq(users.role, 'admin'), eq(users.role, 'owner')))
        .orderBy(users.name);

      dbLearners = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          avatarUrl: users.avatarUrl,
        })
        .from(users)
        .where(eq(users.role, 'learner'))
        .orderBy(users.name);
    } else if (role === 'educator') {
      const [assignedCourses, sessionCourses] = await Promise.all([
        db
          .select({ courseId: courseEducators.courseId })
          .from(courseEducators)
          .where(eq(courseEducators.educatorId, userId)),
        db
          .select({ courseId: sessions.courseId })
          .from(sessions)
          .where(eq(sessions.educatorId, userId)),
      ]);
      const courseIds = Array.from(
        new Set([...assignedCourses.map((c) => c.courseId), ...sessionCourses.map((s) => s.courseId)])
      );

      if (courseIds.length > 0) {
        dbCourses = await db
          .select({
            id: courses.id,
            name: courses.name,
            shortCode: courses.shortCode,
            description: courses.description,
          })
          .from(courses)
          .where(inArray(courses.id, courseIds))
          .orderBy(courses.name);

        const [enrolledLearners, attendedLearners] = await Promise.all([
          db
            .select({ learnerId: courseEnrollments.learnerId })
            .from(courseEnrollments)
            .where(and(inArray(courseEnrollments.courseId, courseIds), ne(courseEnrollments.status, 'cancelled'))),
          db
            .select({ learnerId: sessionAttendees.learnerId })
            .from(sessionAttendees)
            .innerJoin(sessions, eq(sessionAttendees.sessionId, sessions.id))
            .where(eq(sessions.educatorId, userId)),
        ]);
        const learnerIds = Array.from(
          new Set([...enrolledLearners.map((l) => l.learnerId), ...attendedLearners.map((l) => l.learnerId)])
        );
        if (learnerIds.length > 0) {
          dbLearners = await db
            .select({
              id: users.id,
              name: users.name,
              email: users.email,
              avatarUrl: users.avatarUrl,
            })
            .from(users)
            .where(and(eq(users.role, 'learner'), inArray(users.id, learnerIds)))
            .orderBy(users.name);
        }
      }

      dbEducators = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          avatarUrl: users.avatarUrl,
        })
        .from(users)
        .where(eq(users.id, userId));
    } else {
      // learner or parent: scope to own/linked children's enrollments & omit email
      let targetLearnerIds: string[] = [];
      if (role === 'learner') {
        targetLearnerIds = [userId];
      } else {
        const children = await db
          .select({ learnerId: parentProfiles.learnerId })
          .from(parentProfiles)
          .where(eq(parentProfiles.userId, userId));
        targetLearnerIds = Array.from(new Set(children.map((c) => c.learnerId)));
      }

      if (targetLearnerIds.length > 0) {
        const enrollments = await db
          .select({ courseId: courseEnrollments.courseId })
          .from(courseEnrollments)
          .where(
            and(
              inArray(courseEnrollments.learnerId, targetLearnerIds),
              ne(courseEnrollments.status, 'cancelled')
            )
          );
        const courseIds = Array.from(new Set(enrollments.map((e) => e.courseId)));

        if (courseIds.length > 0) {
          dbCourses = await db
            .select({
              id: courses.id,
              name: courses.name,
              shortCode: courses.shortCode,
              description: courses.description,
            })
            .from(courses)
            .where(inArray(courses.id, courseIds))
            .orderBy(courses.name);

          const [courseEds, sessionEds] = await Promise.all([
            db
              .select({ educatorId: courseEducators.educatorId })
              .from(courseEducators)
              .where(inArray(courseEducators.courseId, courseIds)),
            db
              .select({ educatorId: sessions.educatorId })
              .from(sessions)
              .where(inArray(sessions.courseId, courseIds)),
          ]);
          const educatorIds = Array.from(
            new Set([...courseEds.map((e) => e.educatorId), ...sessionEds.map((s) => s.educatorId)])
          );
          if (educatorIds.length > 0) {
            dbEducators = await db
              .select({
                id: users.id,
                name: users.name,
                avatarUrl: users.avatarUrl,
              })
              .from(users)
              .where(inArray(users.id, educatorIds))
              .orderBy(users.name);
          }
        }

        dbLearners = await db
          .select({
            id: users.id,
            name: users.name,
            avatarUrl: users.avatarUrl,
          })
          .from(users)
          .where(inArray(users.id, targetLearnerIds))
          .orderBy(users.name);
      }
    }

    if (!includeEmail) {
      dbEducators = dbEducators.map(({ id, name, avatarUrl }) => ({ id, name, avatarUrl }));
      dbLearners = dbLearners.map(({ id, name, avatarUrl }) => ({ id, name, avatarUrl }));
    }

    // 4. Query all real tags from DB tags table
    const allDbTags = await db
      .select({
        id: tags.id,
        name: tags.name,
        category: tags.category,
      })
      .from(tags)
      .orderBy(desc(tags.createdAt))
      .catch(() => []);

    // Also get tags specifically attached to educators
    const linkedEducatorTags = await db
      .select({ name: tags.name })
      .from(educatorTags)
      .innerJoin(tags, eq(educatorTags.tagId, tags.id))
      .catch(() => []);

    // Also get tags specifically attached to courses
    const linkedCourseTags = await db
      .select({ name: tags.name })
      .from(courseTags)
      .innerJoin(tags, eq(courseTags.tagId, tags.id))
      .catch(() => []);

    // Aggregate unique tag sets
    const educatorTagNames = Array.from(
      new Set([
        ...linkedEducatorTags.map((t) => t.name),
        ...allDbTags.filter((t) => t.category === 'core' || t.category === 'custom').map((t) => t.name),
      ])
    );

    const sessionTagNames = Array.from(
      new Set(
        allDbTags.filter((t) => t.category === 'language' || t.category === 'custom').map((t) => t.name)
      )
    );

    const courseTagNames = Array.from(
      new Set([
        ...linkedCourseTags.map((t) => t.name),
        ...allDbTags.filter((t) => t.category === 'curriculum' || t.category === 'custom').map((t) => t.name),
      ])
    );

    // 5. Query locations: Zoom Online + any distinct locations from sessions
    const locations = [
      { id: 'zoom', name: 'Zoom Online (Cloud)' },
      { id: 'in_person', name: 'In-Person / Campus' },
      { id: 'hybrid', name: 'Hybrid' },
    ];

    return apiSuccess({
      courses: dbCourses,
      educators: dbEducators,
      learners: dbLearners,
      locations,
      educatorTags: educatorTagNames,
      sessionTags: sessionTagNames,
      courseTags: courseTagNames,
      timezones: DEFAULT_TIMEZONES,
    });
  } catch (err: any) {
    console.error('Error fetching calendar filters:', err);
    return apiError(err.message || 'Failed to retrieve calendar filter options', 500);
  }
}
