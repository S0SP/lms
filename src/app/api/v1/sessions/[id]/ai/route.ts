import { type NextRequest } from 'next/server';
import { requireAuth, apiSuccess, apiError } from '@/lib/api';
import { db } from '@/lib/drizzle';
import {
  sessions,
  courses,
  sessionReports,
  timelinePosts,
  polls,
  pollOptions,
  contentSections,
  courseEnrollments,
  sessionAttendees,
  parentProfiles,
} from '@/db/schema';
import { eq, desc, and, ne, inArray } from 'drizzle-orm';
import { quizRepository } from '@/repositories/quizRepository';
import { generateWithGemini, isGeminiEnabled } from '@/lib/integrations/gemini';

type RouteParams = { params: Promise<{ id: string }> };

async function canAccessSession(
  userId: string,
  role: string,
  sessionRow: { id: string; courseId: string; educatorId: string },
): Promise<boolean> {
  if (role === 'owner' || role === 'admin') return true;
  if (role === 'educator') return sessionRow.educatorId === userId;

  if (role === 'learner') {
    const [enrollment] = await db
      .select({ id: courseEnrollments.id })
      .from(courseEnrollments)
      .where(
        and(
          eq(courseEnrollments.courseId, sessionRow.courseId),
          eq(courseEnrollments.learnerId, userId),
          ne(courseEnrollments.status, 'cancelled'),
        ),
      )
      .limit(1);
    if (enrollment) return true;

    const [attendee] = await db
      .select({ id: sessionAttendees.id })
      .from(sessionAttendees)
      .where(
        and(
          eq(sessionAttendees.sessionId, sessionRow.id),
          eq(sessionAttendees.learnerId, userId),
        ),
      )
      .limit(1);
    return Boolean(attendee);
  }

  if (role === 'parent') {
    const linkedLearners = await db
      .select({ learnerId: parentProfiles.learnerId })
      .from(parentProfiles)
      .where(eq(parentProfiles.userId, userId));
    const learnerIds = linkedLearners.map((l) => l.learnerId);
    if (learnerIds.length === 0) return false;

    const [enrollment] = await db
      .select({ id: courseEnrollments.id })
      .from(courseEnrollments)
      .where(
        and(
          eq(courseEnrollments.courseId, sessionRow.courseId),
          inArray(courseEnrollments.learnerId, learnerIds),
          ne(courseEnrollments.status, 'cancelled'),
        ),
      )
      .limit(1);
    if (enrollment) return true;

    const [attendee] = await db
      .select({ id: sessionAttendees.id })
      .from(sessionAttendees)
      .where(
        and(
          eq(sessionAttendees.sessionId, sessionRow.id),
          inArray(sessionAttendees.learnerId, learnerIds),
        ),
      )
      .limit(1);
    return Boolean(attendee);
  }

  return false;
}

async function callAiModel(
  systemPrompt: string,
  userPrompt: string,
  responseMimeType?: string,
): Promise<string> {
  const result = await generateWithGemini({
    system: systemPrompt,
    prompt: userPrompt,
    temperature: 0.3,
    maxOutputTokens: 2048,
    responseMimeType,
  });

  if (!result.ok) {
    throw new Error(result.message);
  }

  return result.text;
}

// ─── GET /api/v1/sessions/[id]/ai ─────────────────────────────────────────────
export async function GET(req: NextRequest, { params }: RouteParams) {
  const { session, error } = await requireAuth();
  if (error) return error;

  const { id } = await params;
  const [sess] = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
  if (!sess) return apiError('Session not found', 404);

  const userId = (session!.user as any).id as string;
  const userRole = (session!.user as any).role as string;
  const allowed = await canAccessSession(userId, userRole, sess);
  if (!allowed) return apiError('Forbidden', 403);

  // Check if reports exist
  const [report] = await db
    .select()
    .from(sessionReports)
    .where(eq(sessionReports.sessionId, id))
    .limit(1);

  // Check if timeline quiz exists
  const quizPosts = await db
    .select({
      id: timelinePosts.id,
      body: timelinePosts.bodyRichtext,
      pollId: polls.id,
    })
    .from(timelinePosts)
    .innerJoin(polls, eq(polls.postId, timelinePosts.id))
    .where(
      and(
        eq(timelinePosts.courseId, sess.courseId),
        eq(polls.isQuizMode, true)
      )
    )
    .orderBy(desc(timelinePosts.createdAt))
    .limit(5);

  return apiSuccess({
    hasAiKey: isGeminiEnabled(),
    aiSummary: sess.aiSummary,
    hasTranscript: Boolean(sess.transcriptText),
    hasQuiz: quizPosts.length > 0,
    recentQuizCount: quizPosts.length,
    hasNotes: Boolean(report?.aiDraft || report?.editedContent),
    notesContent: report?.editedContent || report?.aiDraft || null,
  });
}

// ─── POST /api/v1/sessions/[id]/ai ────────────────────────────────────────────
export async function POST(req: NextRequest, { params }: RouteParams) {
  const { session: authSession, error } = await requireAuth(['owner', 'admin', 'educator']);
  if (error) return error;

  const { id } = await params;
  const [sess] = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
  if (!sess) return apiError('Session not found', 404);

  const currentUserId = authSession!.user!.id as string;
  const currentUserRole = (authSession!.user as any).role as string;

  if (currentUserRole === 'educator' && sess.educatorId !== currentUserId) {
    return apiError('Forbidden', 403);
  }

  const [course] = await db.select().from(courses).where(eq(courses.id, sess.courseId)).limit(1);

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    // empty body defaults to summary
  }
  const action = body.action || 'summary'; // 'quiz' | 'notes' | 'summary'

  if (!isGeminiEnabled()) {
    return apiError(
      'Vertex AI / Gemini is not configured. Configure GOOGLE_CLOUD_PROJECT or GEMINI_API_KEY to enable AI generation.',
      400
    );
  }

  const contextMaterial = sess.transcriptText
    ? `SESSION TRANSCRIPT:\n${sess.transcriptText.slice(0, 8000)}`
    : `SESSION TOPIC: ${sess.topic || sess.title}\nCOURSE: ${course?.name || 'Academic Course'}\nGRADE/BOARD: ${course?.grade || ''} ${course?.board || ''}`;

  try {
    // ── 1. GENERATE QUIZ ──
    if (action === 'quiz') {
      const systemPrompt = `You are an expert curriculum evaluator. Create 3 multiple choice quiz questions based on the session material.
Output strictly a valid JSON object matching this structure:
{
  "questions": [
    {
      "question": "Question text here",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctOptionIndex": 0,
      "explanation": "Brief explanation"
    }
  ]
}
Do not include any markdown wrappers or commentary, only raw JSON.`;

      const rawAiResponse = await callAiModel(systemPrompt, contextMaterial, 'application/json');
      let parsed: any;
      try {
        const cleaned = rawAiResponse.replace(/```json/gi, '').replace(/```/g, '').trim();
        parsed = JSON.parse(cleaned);
      } catch {
        return apiError('Failed to parse AI quiz response. Please try again.', 500);
      }

      const questions = parsed.questions || [];
      if (questions.length === 0) {
        return apiError('AI generated an empty questions list.', 500);
      }

      // 1. Persist complete multi-question quiz in course test builder
      let savedTest: any = null;
      try {
        let [section] = await db
          .select()
          .from(contentSections)
          .where(eq(contentSections.courseId, sess.courseId))
          .limit(1);

        if (!section) {
          const [newSection] = await db
            .insert(contentSections)
            .values({
              courseId: sess.courseId,
              title: 'Session Quizzes & Assessments',
              sortOrder: 0,
            })
            .returning();
          section = newSection;
        }

        if (section) {
          savedTest = await quizRepository.create({
            sectionId: section.id,
            name: `AI Quiz: ${sess.title}`,
            timeLimitSeconds: questions.length * 60,
            isPublished: true,
            questions: questions.map((q: any) => ({
              bodyRichtext: q.question,
              type: 'single_correct',
              marks: 1,
              options: (q.options || []).map((opt: string, idx: number) => ({
                body: opt,
                isCorrect: idx === (q.correctOptionIndex ?? 0),
              })),
            })),
          });
        }
      } catch (saveErr) {
        console.error('[sessions/ai/POST] Error saving quiz to test builder:', saveErr);
      }

      // 2. Automatically post all generated questions to the course timeline as interactive polls
      const timelinePostIds: string[] = [];
      for (let i = 0; i < questions.length; i++) {
        const q = questions[i];
        const [newPost] = await db
          .insert(timelinePosts)
          .values({
            courseId: sess.courseId,
            authorId: currentUserId,
            bodyRichtext: `📝 Post-Session AI Quiz (${i + 1}/${questions.length}): ${sess.title}\n\n${q.question}`,
            commentsDisabled: false,
          })
          .returning();

        if (newPost) {
          timelinePostIds.push(newPost.id);
          const [newPoll] = await db
            .insert(polls)
            .values({
              postId: newPost.id,
              isQuizMode: true,
              showResultsImmediately: true,
            })
            .returning();

          if (newPoll && Array.isArray(q.options)) {
            for (let optIdx = 0; optIdx < q.options.length; optIdx++) {
              await db.insert(pollOptions).values({
                pollId: newPoll.id,
                body: q.options[optIdx],
                isCorrect: optIdx === (q.correctOptionIndex ?? 0),
                sortOrder: optIdx,
              });
            }
          }
        }
      }

      return apiSuccess({
        message: 'Quiz generated and saved successfully',
        questions,
        testId: savedTest?.id,
        timelinePostIds,
      });
    }

    // ── 2. GENERATE REVISION NOTES ──
    if (action === 'notes') {
      const systemPrompt = `You are a world-class academic tutor. Write structured revision notes in clean Markdown for this session.
Structure:
# Revision Notes: [Session Title]
### Key Concepts Covered
- ...
### Core Definitions & Formulas
- ...
### Practice Exercises & Problem Breakdown
- ...
### Action Items & Next Steps
- ...`;

      const notesMarkdown = await callAiModel(systemPrompt, contextMaterial);

      await db
        .insert(sessionReports)
        .values({
          sessionId: id,
          learnerId: currentUserId,
          aiDraft: notesMarkdown,
          publishedAt: new Date(),
          publishedBy: currentUserId,
        })
        .catch(async () => {
          // If already exists, update
          await db
            .update(sessionReports)
            .set({ aiDraft: notesMarkdown })
            .where(eq(sessionReports.sessionId, id));
        });

      // Post revision notes summary to timeline so student can view
      await db
        .insert(timelinePosts)
        .values({
          courseId: sess.courseId,
          authorId: currentUserId,
          bodyRichtext: `📚 Revision Notes Generated: ${sess.title}\n\n${notesMarkdown.slice(0, 500)}...\n\n(Full notes available in Session Details)`,
        })
        .catch(() => {});

      return apiSuccess({
        message: 'Revision notes generated successfully',
        notes: notesMarkdown,
      });
    }

    // ── 3. GENERATE SUMMARY ──
    const summaryPrompt = `You are an educational assistant. Provide a concise 2-3 paragraph pedagogical summary of the tutoring session.
Highlight concepts discussed, student understanding, problem solving practiced, and areas for upcoming revision.`;

    const summaryText = await callAiModel(summaryPrompt, contextMaterial);

    await db
      .update(sessions)
      .set({
        aiSummary: summaryText,
        updatedAt: new Date(),
      })
      .where(eq(sessions.id, id));

    return apiSuccess({
      message: 'AI Summary generated successfully',
      summary: summaryText,
    });
  } catch (err: any) {
    console.error('[sessions/ai/POST] Generation error:', err);
    return apiError(err?.message || 'AI generation failed', 500);
  }
}
