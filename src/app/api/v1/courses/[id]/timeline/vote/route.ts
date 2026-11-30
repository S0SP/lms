import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { canAccessCourse, isAdmin } from '@/lib/authz';
import { db } from '@/lib/drizzle';
import { pollResponses, pollOptions, polls, timelinePosts } from '@/db/schema';
import { eq, and, asc, sql, inArray } from 'drizzle-orm';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// POST /api/v1/courses/[id]/timeline/vote
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const { id: courseId } = await params;
  const userId = session!.user!.id as string;
  const role = (session!.user as any).role as string;

  const allowed = await canAccessCourse(userId, role, courseId);
  if (!allowed) return apiError('Forbidden', 403);

  const body = await req.json();
  const optionId = body.optionId;

  if (!optionId || typeof optionId !== 'string' || !UUID_RE.test(optionId)) {
    return apiError('Valid optionId is required', 400);
  }

  // Verify option exists AND belongs to this course
  const [optionRow] = await db
    .select({
      id: pollOptions.id,
      pollId: pollOptions.pollId,
      isCorrect: pollOptions.isCorrect,
      isQuizMode: polls.isQuizMode,
      showResultsImmediately: polls.showResultsImmediately,
      endedAt: polls.endedAt,
    })
    .from(pollOptions)
    .innerJoin(polls, eq(pollOptions.pollId, polls.id))
    .innerJoin(timelinePosts, eq(polls.postId, timelinePosts.id))
    .where(and(eq(pollOptions.id, optionId), eq(timelinePosts.courseId, courseId)))
    .limit(1);

  if (!optionRow) {
    return apiError('Option not found', 404);
  }

  if (optionRow.endedAt && optionRow.endedAt < new Date()) {
    return apiError('Poll has ended', 400);
  }

  const voteResult = await db.transaction(async (tx) => {
    const allPollOptions = await tx
      .select({ id: pollOptions.id })
      .from(pollOptions)
      .where(eq(pollOptions.pollId, optionRow.pollId));

    const pollOptionIds = allPollOptions.map((o) => o.id);

    if (pollOptionIds.length > 0) {
      const existingVotes = await tx
        .select({ id: pollResponses.id })
        .from(pollResponses)
        .where(
          and(
            inArray(pollResponses.optionId, pollOptionIds),
            eq(pollResponses.learnerId, userId)
          )
        );

      if (optionRow.isQuizMode && existingVotes.length > 0) {
        return { conflict: true as const };
      }

      if (existingVotes.length > 0) {
        await tx
          .delete(pollResponses)
          .where(
            and(
              inArray(pollResponses.optionId, pollOptionIds),
              eq(pollResponses.learnerId, userId)
            )
          );
      }
    }

    await tx.insert(pollResponses).values({
      optionId,
      learnerId: userId,
    });

    return { conflict: false as const };
  });

  if (voteResult.conflict) {
    return apiError('Cannot change vote in quiz mode', 409);
  }

  // Fetch updated votes for this poll
  const optionsRows = await db
    .select()
    .from(pollOptions)
    .where(eq(pollOptions.pollId, optionRow.pollId))
    .orderBy(asc(pollOptions.sortOrder));

  const isPrivileged = isAdmin(role) || role === 'educator';
  const canSeeResults = isPrivileged || optionRow.showResultsImmediately;

  const allOptionIds = optionsRows.map((o) => o.id);
  const voteCounts: Record<string, number> = {};

  if (canSeeResults && allOptionIds.length > 0) {
    const votes = await db
      .select({
        optionId: pollResponses.optionId,
        count: sql<number>`count(*)::int`,
      })
      .from(pollResponses)
      .where(inArray(pollResponses.optionId, allOptionIds))
      .groupBy(pollResponses.optionId);

    for (const v of votes) {
      voteCounts[v.optionId] = v.count;
    }
  }

  const totalVotes = canSeeResults
    ? optionsRows.reduce((acc, curr) => acc + (voteCounts[curr.id] || 0), 0)
    : undefined;

  return apiSuccess({
    voted: true,
    optionId,
    isCorrect: optionRow.isCorrect,
    ...(canSeeResults ? { totalVotes } : {}),
    options: optionsRows.map((o) => {
      const votes = voteCounts[o.id] || 0;
      return {
        id: o.id,
        body: o.body,
        isCorrect: o.isCorrect,
        ...(canSeeResults
          ? {
              votes,
              pct: totalVotes && totalVotes > 0 ? Math.round((votes / totalVotes) * 100) : 0,
            }
          : {}),
      };
    }),
  });
}
