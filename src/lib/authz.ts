import { db } from '@/lib/drizzle';
import {
  courseEducators,
  courseEnrollments,
  parentProfiles,
  sessions,
  contentSections,
  contentResources,
} from '@/db/schema';
import { eq, and, ne } from 'drizzle-orm';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value?: string | null): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * Returns true if the user role has organization-wide administrative privileges.
 */
export function isAdmin(role?: string): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Checks whether an educator is explicitly assigned to a course.
 */
export async function isEducatorAssignedToCourse(
  educatorId: string,
  courseId: string
): Promise<boolean> {
  if (!isUuid(educatorId) || !isUuid(courseId)) return false;

  const [row] = await db
    .select({ id: courseEducators.id })
    .from(courseEducators)
    .where(
      and(
        eq(courseEducators.educatorId, educatorId),
        eq(courseEducators.courseId, courseId)
      )
    )
    .limit(1);

  return Boolean(row);
}

/**
 * Checks whether a learner has a non-cancelled enrollment in a course.
 */
export async function isLearnerEnrolledInCourse(
  learnerId: string,
  courseId: string
): Promise<boolean> {
  if (!isUuid(learnerId) || !isUuid(courseId)) return false;

  const [row] = await db
    .select({ id: courseEnrollments.id })
    .from(courseEnrollments)
    .where(
      and(
        eq(courseEnrollments.learnerId, learnerId),
        eq(courseEnrollments.courseId, courseId),
        ne(courseEnrollments.status, 'cancelled')
      )
    )
    .limit(1);

  return Boolean(row);
}

/**
 * Checks whether a parent user is linked to at least one learner enrolled in the course.
 */
export async function isParentOfEnrolledLearner(
  parentUserId: string,
  courseId: string
): Promise<boolean> {
  if (!isUuid(parentUserId) || !isUuid(courseId)) return false;

  const [row] = await db
    .select({ id: courseEnrollments.id })
    .from(parentProfiles)
    .innerJoin(
      courseEnrollments,
      eq(parentProfiles.learnerId, courseEnrollments.learnerId)
    )
    .where(
      and(
        eq(parentProfiles.userId, parentUserId),
        eq(courseEnrollments.courseId, courseId),
        ne(courseEnrollments.status, 'cancelled')
      )
    )
    .limit(1);

  return Boolean(row);
}

/**
 * Checks whether a user can read/access a course based on their role and relationship.
 */
export async function canAccessCourse(
  userId: string,
  role: string,
  courseId: string
): Promise<boolean> {
  if (!isUuid(courseId)) return false;
  if (isAdmin(role)) return true;
  if (role === 'educator') return isEducatorAssignedToCourse(userId, courseId);
  if (role === 'learner') return isLearnerEnrolledInCourse(userId, courseId);
  if (role === 'parent') return isParentOfEnrolledLearner(userId, courseId);
  return false;
}

/**
 * Checks whether a user can manage/edit a course (owner/admin or assigned educator).
 */
export async function canManageCourse(
  userId: string,
  role: string,
  courseId: string
): Promise<boolean> {
  if (!isUuid(courseId)) return false;
  if (isAdmin(role)) return true;
  if (role === 'educator') return isEducatorAssignedToCourse(userId, courseId);
  return false;
}

/**
 * Checks whether a user can access a specific session based on their role and course/session relationship.
 */
export async function canAccessSession(
  userId: string,
  role: string,
  sessionId: string
): Promise<boolean> {
  if (!isUuid(sessionId)) return false;
  if (isAdmin(role)) return true;

  const [sessionRow] = await db
    .select({
      id: sessions.id,
      courseId: sessions.courseId,
      educatorId: sessions.educatorId,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);

  if (!sessionRow) return false;

  if (role === 'educator') {
    if (sessionRow.educatorId === userId) return true;
    return isEducatorAssignedToCourse(userId, sessionRow.courseId);
  }
  if (role === 'learner') {
    return isLearnerEnrolledInCourse(userId, sessionRow.courseId);
  }
  if (role === 'parent') {
    return isParentOfEnrolledLearner(userId, sessionRow.courseId);
  }
  return false;
}

/**
 * Resolves the owning course ID from a curriculum section ID.
 */
export async function resolveCourseIdFromSection(
  sectionId: string
): Promise<string | null> {
  if (!isUuid(sectionId)) return null;

  const [row] = await db
    .select({ courseId: contentSections.courseId })
    .from(contentSections)
    .where(eq(contentSections.id, sectionId))
    .limit(1);

  return row?.courseId ?? null;
}

/**
 * Resolves the owning course ID from a curriculum resource ID.
 */
export async function resolveCourseIdFromResource(
  resourceId: string
): Promise<string | null> {
  if (!isUuid(resourceId)) return null;

  const [row] = await db
    .select({ courseId: contentSections.courseId })
    .from(contentResources)
    .innerJoin(contentSections, eq(contentResources.sectionId, contentSections.id))
    .where(eq(contentResources.id, resourceId))
    .limit(1);

  return row?.courseId ?? null;
}
