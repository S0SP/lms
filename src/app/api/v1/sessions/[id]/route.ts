import { type NextRequest } from 'next/server';
import { z } from 'zod';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { canAccessSession } from '@/lib/authz';
import { db } from '@/lib/drizzle';
import { parentProfiles } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { sessionService } from '@/services/sessionService';

type Params = { params: Promise<{ id: string }> };

// GET /api/v1/sessions/[id]
export async function GET(req: NextRequest, { params }: Params) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator', 'learner', 'parent']);
  if (error) return error;

  const { id } = await params;
  const role = (session!.user as any).role as string;
  const userId = session!.user!.id as string;

  const sess = await sessionService.getSessionById(id);

  if (!sess) return apiError('Session not found', 404);

  const allowed = await canAccessSession(userId, role, id);
  if (!allowed) {
    return apiError('Forbidden', 403);
  }

  // Get attendees (filter PII for learner/parent callers)
  const allAttendees = await sessionService.getSessionAttendees(id);
  let attendees = allAttendees;
  if (role === 'learner') {
    attendees = allAttendees.filter((a) => a.id === userId);
  } else if (role === 'parent') {
    const children = await db
      .select({ learnerId: parentProfiles.learnerId })
      .from(parentProfiles)
      .where(eq(parentProfiles.userId, userId));
    const childIds = new Set(children.map((c) => c.learnerId));
    attendees = allAttendees.filter((a) => a.id !== null && childIds.has(a.id));
  }

  // Get feedback (educators and admins only)
  let feedback = null;
  if (role !== 'learner' && role !== 'parent') {
    feedback = await sessionService.getSessionFeedback(id);
  }

  return apiSuccess({ ...sess, attendees, feedback });
}

// PATCH /api/v1/sessions/[id]
const patchSessionSchema = z.object({
  title: z.string().min(1).optional(),
  topic: z.string().optional(),
  scheduledAt: z.string().datetime().optional(),
  durationMin: z.number().int().min(15).max(480).optional(),
  status: z.enum(['scheduled', 'live', 'completed', 'cancelled', 'no_show']).optional(),
  creditsConsumed: z.number().min(0).optional(),
  educatorId: z.string().uuid().optional(),
  changeReason: z.string().optional(),
  notifyParties: z.boolean().optional(),
  allowConflict: z.boolean().optional(),
});

export async function PATCH(req: NextRequest, { params }: Params) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator']);
  if (error) return error;

  const { id } = await params;
  const body = await req.json();
  const parsed = patchSessionSchema.safeParse(body);
  if (!parsed.success) return apiError(parsed.error.message);

  const data = parsed.data;

  // Check session exists
  const existing = await sessionService.getSessionById(id);
  if (!existing) return apiError('Session not found', 404);

  // Educator can only update their own sessions
  const role = (session!.user as any).role as string;
  const userId = session!.user!.id as string;
  if (role === 'educator' && existing.educatorId !== userId) {
    return apiError('Forbidden', 403);
  }

  const updateData: any = {};
  if (data.title !== undefined) updateData.title = data.title;
  if (data.topic !== undefined) updateData.topic = data.topic;
  if (data.scheduledAt !== undefined) updateData.scheduledAt = new Date(data.scheduledAt);
  if (data.durationMin !== undefined) updateData.durationMin = data.durationMin;
  if (data.status !== undefined) updateData.status = data.status;
  if (data.creditsConsumed !== undefined) updateData.creditsConsumed = String(data.creditsConsumed);

  // Reassign Educator / Host (Admin/Owner only)
  if (data.educatorId !== undefined) {
    if (role !== 'admin' && role !== 'owner') {
      return apiError('Only admins and owners can reassign session hosts', 403);
    }
    updateData.educatorId = data.educatorId;
    if (data.changeReason) {
      updateData.changeReason = data.changeReason;
    }
    if (data.notifyParties !== undefined) {
      updateData.notifyParties = data.notifyParties;
    }
    if (data.allowConflict !== undefined) {
      updateData.allowConflict = data.allowConflict;
    }
  }

  // If cancelling, stamp cancelledAt
  if (data.status === 'cancelled') {
    updateData.cancelledAt = new Date();
    updateData.cancelledBy = userId;
  }

  try {
    const updated = await sessionService.updateSession(id, updateData);
    return apiSuccess(updated);
  } catch (err: any) {
    if (err.code === 'CONFLICT') {
      return apiError(err.message, 409);
    }
    console.error('Failed to update session:', err);
    return apiError(err.message || 'Failed to update session', 500);
  }
}

// DELETE /api/v1/sessions/[id]
export async function DELETE(req: NextRequest, { params }: Params) {
  const { session, error } = await requireAuth(['owner', 'admin', 'educator']);
  if (error) return error;

  const { id } = await params;
  const role = (session!.user as any).role as string;
  const userId = session!.user!.id as string;

  const existing = await sessionService.getSessionById(id);
  if (!existing) return apiError('Session not found', 404);

  // Educators can only delete their own sessions
  if (role === 'educator' && existing.educatorId !== userId) {
    return apiError('Forbidden: Educators can only delete their own sessions', 403);
  }

  await sessionService.deleteSession(id);

  return apiSuccess({ deleted: true });
}
