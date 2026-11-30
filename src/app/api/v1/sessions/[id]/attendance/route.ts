import { type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { canAccessSession } from '@/lib/authz';
import { db } from '@/lib/drizzle';
import { sessionAttendees, users, zoomAttendance, parentProfiles, sessions } from '@/db/schema';
import { eq } from 'drizzle-orm';

type Params = { params: Promise<{ id: string }> };

// GET /api/v1/sessions/[id]/attendance
export async function GET(req: NextRequest, { params }: Params) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator', 'learner', 'parent']);
  if (error) return error;

  const { id: sessionId } = await params;
  const role = (session!.user as any).role as string;
  const userId = session!.user!.id as string;

  const allowed = await canAccessSession(userId, role, sessionId);
  if (!allowed) {
    return apiError('Forbidden', 403);
  }

  try {
    const attendees = await db
      .select({
        id: sessionAttendees.id,
        learnerId: sessionAttendees.learnerId,
        attended: sessionAttendees.attended,
        learnerName: users.name,
        learnerEmail: users.email,
        avatarUrl: users.avatarUrl,
      })
      .from(sessionAttendees)
      .innerJoin(users, eq(sessionAttendees.learnerId, users.id))
      .where(eq(sessionAttendees.sessionId, sessionId));

    let visibleAttendees = attendees;
    if (role === 'learner') {
      visibleAttendees = attendees.filter((att) => att.learnerId === userId);
    } else if (role === 'parent') {
      const children = await db
        .select({ learnerId: parentProfiles.learnerId })
        .from(parentProfiles)
        .where(eq(parentProfiles.userId, userId));
      const childIds = new Set(children.map((c) => c.learnerId));
      visibleAttendees = attendees.filter((att) => childIds.has(att.learnerId));
    }

    const zoomLogs = await db
      .select()
      .from(zoomAttendance)
      .where(eq(zoomAttendance.sessionId, sessionId));

    const enriched = visibleAttendees.map((att) => {
      const zoomLog = zoomLogs.find((z) => z.userId === att.learnerId);
      return {
        id: att.id,
        learnerId: att.learnerId,
        learnerName: att.learnerName,
        learnerEmail: att.learnerEmail,
        avatarUrl: att.avatarUrl,
        isPresent: Boolean(zoomLog) || Boolean(att.attended),
        joinTime: zoomLog?.eventAt || null,
        durationSeconds: zoomLog?.durationSeconds || null,
      };
    });

    return apiSuccess(enriched);
  } catch (err: any) {
    console.error('Error fetching attendance:', err);
    return apiError('Failed to fetch session attendance', 500);
  }
}

// POST /api/v1/sessions/[id]/attendance
// Add or update attendees for this session
const addAttendeeSchema = z.object({
  learnerId: z.string().uuid(),
});

export async function POST(req: NextRequest, { params }: Params) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator']);
  if (error) return error;

  const { id: sessionId } = await params;
  const role = (session!.user as any).role as string;
  const userId = session!.user!.id as string;

  const [sess] = await db
    .select({ id: sessions.id, educatorId: sessions.educatorId })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);

  if (!sess) return apiError('Session not found', 404);
  if (role === 'educator' && sess.educatorId !== userId) {
    return apiError('Forbidden', 403);
  }

  const body = await req.json();
  const parsed = addAttendeeSchema.safeParse(body);
  if (!parsed.success) return apiError(parsed.error.message, 400);

  try {
    const [created] = await db
      .insert(sessionAttendees)
      .values({
        sessionId,
        learnerId: parsed.data.learnerId,
      })
      .returning();

    return apiSuccess(created, undefined, 201);
  } catch (err: any) {
    return apiError(err.message || 'Failed to update attendance', 500);
  }
}
