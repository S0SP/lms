import { db } from '@/lib/drizzle';
import {
  courseEnrollments,
  sessionAttendees,
  sessions,
  credits,
  creditLedger,
  courseEducators,
  users,
  courses,
} from '@/db/schema';
import { eq, and, ne } from 'drizzle-orm';

export interface ClassEnrollmentResult {
  enrollmentId: string;
  learnerId: string;
  courseId: string;
  courseName: string;
  educatorId?: string | null;
  educatorName?: string | null;
  sessionsLinked: number;
}

export interface EnrollStudentOptions {
  initialCredits?: number;
  adjustedBy?: string;
}

/**
 * Enrolls a student into a class/course and automatically synchronizes
 * all calendar dates, attendees, credits, and educator bindings inside a transaction.
 */
export async function enrollStudentInClass(
  learnerId: string,
  courseId: string,
  assignedEducatorId?: string,
  options?: EnrollStudentOptions
): Promise<ClassEnrollmentResult> {
  return await db.transaction(async (tx) => {
    // 1. Verify course exists
    const [course] = await tx
      .select({ id: courses.id, name: courses.name })
      .from(courses)
      .where(eq(courses.id, courseId))
      .limit(1);

    if (!course) {
      throw new Error('Course not found');
    }

    // 2. Check or insert into course_enrollments
    const [existingEnrollment] = await tx
      .select()
      .from(courseEnrollments)
      .where(and(eq(courseEnrollments.learnerId, learnerId), eq(courseEnrollments.courseId, courseId)))
      .limit(1);

    let enrollmentId = existingEnrollment?.id;

    if (!existingEnrollment) {
      const [created] = await tx
        .insert(courseEnrollments)
        .values({
          learnerId,
          courseId,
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

    // 3. Ensure credit row exists for this learner & course (default 0.0, never hardcoded free credits)
    const [existingCredit] = await tx
      .select({ id: credits.id })
      .from(credits)
      .where(and(eq(credits.learnerId, learnerId), eq(credits.courseId, courseId)))
      .limit(1);

    if (!existingCredit) {
      const initialCredits =
        typeof options?.initialCredits === 'number' &&
        Number.isFinite(options.initialCredits) &&
        options.initialCredits > 0
          ? options.initialCredits
          : 0;
      const initialStr = initialCredits > 0 ? initialCredits.toFixed(2) : '0.0';

      await tx.insert(credits).values({
        learnerId,
        courseId,
        total: initialStr,
        consumed: '0.0',
        adjustedBy: initialCredits > 0 ? (options?.adjustedBy ?? null) : null,
        adjustedAt: initialCredits > 0 ? new Date() : null,
      });

      if (initialCredits > 0) {
        await tx.insert(creditLedger).values({
          courseId,
          learnerId,
          delta: initialStr,
          balanceAfter: initialStr,
          note: 'Initial enrollment credits',
          source: 'admin',
          adjustedBy: options?.adjustedBy ?? null,
        });
      }
    }

    // 4. Resolve educator for the class
    let targetEducatorId = assignedEducatorId;
    if (!targetEducatorId) {
      const [assigned] = await tx
        .select({ educatorId: courseEducators.educatorId })
        .from(courseEducators)
        .where(eq(courseEducators.courseId, courseId))
        .limit(1);
      targetEducatorId = assigned?.educatorId;
    }

    let educatorName: string | null = null;
    if (targetEducatorId) {
      const [eduUser] = await tx
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, targetEducatorId))
        .limit(1);
      educatorName = eduUser?.name ?? null;

      // Ensure educator is recorded in course_educators
      const [eduCourseRel] = await tx
        .select({ id: courseEducators.id })
        .from(courseEducators)
        .where(and(eq(courseEducators.courseId, courseId), eq(courseEducators.educatorId, targetEducatorId)))
        .limit(1);

      if (!eduCourseRel) {
        await tx.insert(courseEducators).values({
          courseId,
          educatorId: targetEducatorId,
        });
      }
    }

    // 5. Find ALL active sessions for this course and automatically link the learner
    const courseSessions = await tx
      .select({
        id: sessions.id,
        educatorId: sessions.educatorId,
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.courseId, courseId),
          ne(sessions.status, 'cancelled')
        )
      );

    let linkedCount = 0;
    for (const s of courseSessions) {
      // Check if attendee already exists
      const [attendee] = await tx
        .select({ id: sessionAttendees.id })
        .from(sessionAttendees)
        .where(and(eq(sessionAttendees.sessionId, s.id), eq(sessionAttendees.learnerId, learnerId)))
        .limit(1);

      if (!attendee) {
        await tx.insert(sessionAttendees).values({
          sessionId: s.id,
          learnerId,
        });
        linkedCount++;
      }

      // If session had no educator assigned, attach the course educator
      if (targetEducatorId && !s.educatorId) {
        await tx
          .update(sessions)
          .set({ educatorId: targetEducatorId })
          .where(eq(sessions.id, s.id));
      }
    }

    return {
      enrollmentId: enrollmentId!,
      learnerId,
      courseId,
      courseName: course.name,
      educatorId: targetEducatorId,
      educatorName,
      sessionsLinked: linkedCount,
    };
  });
}
